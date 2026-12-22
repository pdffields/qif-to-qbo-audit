#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TRANSACTIONS = 100_000;
const MAX_SPLITS_PER_TX = 200;
const MAX_SINGLE_AMOUNT_CENTS = 9_999_999_999_999;

export function parseQifDate(raw) {
	const cleaned = String(raw ?? '').trim().replace(/'/g, '/').replace(/\s+/g, '');
	const parts = cleaned.split(/[\/.-]/).filter(Boolean);
	if (parts.length !== 3) return null;
	let [mStr, dStr, yStr] = parts;
	let month = Number(mStr);
	let day = Number(dStr);
	let year = Number(yStr);
	if (!Number.isInteger(month) || !Number.isInteger(day) || !Number.isInteger(year)) return null;
	if (yStr.length === 2) year += year >= 70 ? 1900 : 2000;
	if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2199) return null;
	return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseQifAmountToCents(raw) {
	let s = String(raw ?? '').trim().replace(/[$,\s]/g, '');
	if (!s) return null;
	let neg = false;
	if (s.startsWith('(') && s.endsWith(')')) {
		neg = true;
		s = s.slice(1, -1);
	} else if (s.endsWith('-')) {
		neg = true;
		s = s.slice(0, -1);
	} else if (s.startsWith('-')) {
		neg = true;
		s = s.slice(1);
	} else if (s.startsWith('+')) {
		s = s.slice(1);
	}
	const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
	if (!m) return null;
	const whole = BigInt(m[1]);
	const frac = (m[2] ?? '').padEnd(2, '0').slice(0, 2);
	let cents = whole * 100n + BigInt(frac);
	if (cents > BigInt(MAX_SINGLE_AMOUNT_CENTS)) return null;
	if (neg && cents !== 0n) cents = -cents;
	return Number(cents);
}

export function formatCents(centsBig) {
	const neg = centsBig < 0n;
	const abs = neg ? -centsBig : centsBig;
	const whole = abs / 100n;
	const frac = String(abs % 100n).padStart(2, '0');
	return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function hasFormulaRisk(value) {
	const s = String(value ?? '');
	return /^[\t\r]/.test(s) || /^[=+\-@]/.test(s.trimStart());
}

export function sanitizeOfxText(raw, maxLen) {
	const cleaned = String(raw ?? '')
		.replace(/[\r\n\t]+/g, ' ')
		.replace(/[^\x20-\x7E]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	let out = '';
	for (const ch of cleaned) {
		const token = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch;
		if (out.length + token.length > maxLen) break;
		out += token;
	}
	return out;
}

export function parseQifText(text) {
	if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
		throw new Error('Input .QIF exceeds 25 MB limit.');
	}
	const clean = text.startsWith('\uFEFF') ? text.slice(1) : text;
	const lines = clean.split(/\r?\n/);

	const transactions = [];
	let mode = 'none';
	let creditsBig = 0n;
	let debitsBig = 0n;
	let ol222RiskRows = 0;
	let formulaRiskCells = 0;
	let splitTransactions = 0;

	let cur = null;
	const resetCur = () => {
		cur = { date: '', amount: null, payee: '', memo: '', category: '', checkNum: '', splits: [] };
	};
	resetCur();

	for (const rawLine of lines) {
		const line = rawLine.trimEnd();
		if (!line) continue;
		if (line.startsWith('!')) {
			const header = line.slice(1).trim().toLowerCase();
			if (header === 'account') mode = 'account';
			else if (header.startsWith('type:bank') || header.startsWith('type:ccard') || header.startsWith('type:cash') || header.startsWith('type:oth')) mode = 'tx';
			else mode = 'skip';
			resetCur();
			continue;
		}
		if (line === '^') {
			if (mode === 'tx' && cur.date && cur.amount !== null) {
				if (transactions.length >= MAX_TRANSACTIONS) {
					throw new Error(`Input exceeds ${MAX_TRANSACTIONS} transaction limit.`);
				}
				const isoDate = parseQifDate(cur.date);
				if (isoDate) {
					const rawPayee = cur.payee || 'Unlabeled Transaction';
					const ol222Risk = /[&<>]|[^\x20-\x7E]/.test(rawPayee + cur.memo) || rawPayee.length > 32;
					if (ol222Risk) ol222RiskRows++;
					let fRisk = false;
					for (const field of [rawPayee, cur.memo, cur.category, cur.checkNum]) {
						if (hasFormulaRisk(field)) {
							formulaRiskCells++;
							fRisk = true;
						}
					}
					if (cur.splits.length > 0) splitTransactions++;
					const amtBig = BigInt(cur.amount);
					if (amtBig >= 0n) creditsBig += amtBig;
					else debitsBig += -amtBig;
					transactions.push({
						isoDate,
						amountCents: cur.amount,
						payee: rawPayee,
						memo: cur.memo,
						category: cur.category,
						checkNum: cur.checkNum,
						splits: cur.splits,
						ol222Risk,
						formulaRisk: fRisk
					});
				}
			}
			resetCur();
			continue;
		}
		if (mode !== 'tx') continue;
		const tag = line[0];
		const val = line.slice(1);
		if (tag === 'D') cur.date = val;
		else if (tag === 'T') cur.amount = parseQifAmountToCents(val);
		else if (tag === 'U' && cur.amount === null) cur.amount = parseQifAmountToCents(val);
		else if (tag === 'P') cur.payee = val.trim();
		else if (tag === 'M') cur.memo = val.trim();
		else if (tag === 'L') cur.category = val.trim();
		else if (tag === 'N') cur.checkNum = val.trim();
		else if (tag === 'S') {
			if (cur.splits.length >= MAX_SPLITS_PER_TX) throw new Error(`Split limit (${MAX_SPLITS_PER_TX}) exceeded.`);
			cur.splits.push({ category: val.trim(), memo: '', amountCents: 0 });
		} else if (tag === 'E' && cur.splits.length > 0) {
			cur.splits[cur.splits.length - 1].memo = val.trim();
		} else if (tag === '$' && cur.splits.length > 0) {
			cur.splits[cur.splits.length - 1].amountCents = parseQifAmountToCents(val) ?? 0;
		}
	}

	return {
		transactionCount: transactions.length,
		splitTransactions,
		ol222RiskRows,
		formulaRiskCells,
		totalCredits: formatCents(creditsBig),
		totalDebits: formatCents(-debitsBig),
		netChange: formatCents(creditsBig - debitsBig),
		transactions
	};
}

export function compileQbo(parsed, opts = {}) {
	const bid = String(opts.bid ?? '10898').trim();
	if (!/^\d{1,10}$/.test(bid)) throw new Error('INTU.BID must be 1 to 10 digits.');
	const accountType = opts.accountType === 'SAVINGS' || opts.accountType === 'CREDITCARD' ? opts.accountType : 'CHECKING';
	const accountId = String(opts.accountId ?? '0000000001').replace(/[^A-Za-z0-9]/g, '').slice(0, 22) || '0000000001';
	const invertSigns = Boolean(opts.invertSigns);
	const collisions = new Map();
	let netBig = 0n;
	const txLines = [];

	for (const tx of parsed.transactions) {
		const cents = invertSigns ? -tx.amountCents : tx.amountCents;
		netBig += BigInt(cents);
		const ymd = tx.isoDate.replace(/-/g, '');
		const hash = createHash('sha256').update(`${tx.isoDate}|${cents}|${tx.payee}|${tx.checkNum}`).digest('hex').slice(0, 8);
		const base = `${ymd}-${hash}`;
		const seq = (collisions.get(base) ?? 0) + 1;
		collisions.set(base, seq);
		const fitId = `${base}-${seq}`;
		const trnType = tx.checkNum && /^\d+$/.test(tx.checkNum) ? 'CHECK' : cents >= 0 ? 'CREDIT' : 'DEBIT';
		const name = sanitizeOfxText(tx.payee, 32) || 'Transaction';
		const memo = sanitizeOfxText(tx.memo || tx.category, 255);
		const checkNum = tx.checkNum.replace(/[^A-Za-z0-9-]/g, '').slice(0, 12);
		txLines.push('<STMTTRN>', `<TRNTYPE>${trnType}`, `<DTPOSTED>${ymd}120000`, `<TRNAMT>${formatCents(BigInt(cents))}`, `<FITID>${fitId}`);
		if (checkNum) txLines.push(`<CHECKNUM>${checkNum}`);
		txLines.push(`<NAME>${name}`);
		if (memo) txLines.push(`<MEMO>${memo}`);
		txLines.push('</STMTTRN>');
	}

	const dates = parsed.transactions.map((t) => t.isoDate.replace(/-/g, '')).sort();
	const dtStart = dates[0] ?? '20260101';
	const dtEnd = dates[dates.length - 1] ?? dtStart;
	const ledgerBal = `<LEDGERBAL><BALAMT>${formatCents(netBig)}<DTASOF>${dtEnd}120000</LEDGERBAL>`;
	const stmt =
		accountType === 'CREDITCARD'
			? ['<CREDITCARDMSGSRSV1>', '<CCSTMTTRNRS>', '<TRNUID>1001', '<STATUS><CODE>0<SEVERITY>INFO</STATUS>', '<CCSTMTRS>', '<CURDEF>USD', `<CCACCTFROM><ACCTID>${accountId}</CCACCTFROM>`, `<BANKTRANLIST><DTSTART>${dtStart}120000<DTEND>${dtEnd}120000`, ...txLines, '</BANKTRANLIST>', ledgerBal, '</CCSTMTRS>', '</CCSTMTTRNRS>', '</CREDITCARDMSGSRSV1>']
			: ['<BANKMSGSRSV1>', '<STMTTRNRS>', '<TRNUID>1001', '<STATUS><CODE>0<SEVERITY>INFO</STATUS>', '<STMTRS>', '<CURDEF>USD', `<BANKACCTFROM><BANKID>000000000<ACCTID>${accountId}<ACCTTYPE>${accountType}</BANKACCTFROM>`, `<BANKTRANLIST><DTSTART>${dtStart}120000<DTEND>${dtEnd}120000`, ...txLines, '</BANKTRANLIST>', ledgerBal, '</STMTRS>', '</STMTTRNRS>', '</BANKMSGSRSV1>'];

	return [
		'OFXHEADER:100', 'DATA:OFXSGML', 'VERSION:102', 'SECURITY:NONE', 'ENCODING:USASCII',
		'CHARSET:1252', 'COMPRESSION:NONE', 'OLDFILEUID:NONE', 'NEWFILEUID:NONE', '',
		'<OFX>', '<SIGNONMSGSRSV1>', '<SONRS>', '<STATUS><CODE>0<SEVERITY>INFO</STATUS>',
		`<DTSERVER>${dtEnd}120000`, '<LANGUAGE>ENG', `<INTU.BID>${bid}`, '</SONRS>', '</SIGNONMSGSRSV1>',
		...stmt, '</OFX>'
	].join('\r\n');
}

function main() {
	const args = process.argv.slice(2);
	if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
		console.log('Usage: node cli.mjs <file.qif> [--json] [--bid 10898] [--type CHECKING|SAVINGS|CREDITCARD] [--invert-signs] [--out file.qbo]');
		process.exit(0);
	}
	const file = args.find((a) => !a.startsWith('-'));
	if (!file) {
		console.error('Error: Provide a .QIF input file path.');
		process.exit(1);
	}
	const getFlag = (name) => {
		const idx = args.indexOf(name);
		return idx >= 0 ? args[idx + 1] : undefined;
	};
	const parsed = parseQifText(readFileSync(file, 'utf8'));
	const outPath = getFlag('--out');
	if (outPath) {
		const qbo = compileQbo(parsed, {
			bid: getFlag('--bid') ?? '10898',
			accountType: getFlag('--type') ?? 'CHECKING',
			invertSigns: args.includes('--invert-signs')
		});
		writeFileSync(outPath, qbo, 'utf8');
	}
	const summary = {
		file,
		transactionCount: parsed.transactionCount,
		splitTransactions: parsed.splitTransactions,
		ol222RiskRows: parsed.ol222RiskRows,
		formulaRiskCells: parsed.formulaRiskCells,
		totalCredits: parsed.totalCredits,
		totalDebits: parsed.totalDebits,
		netChange: parsed.netChange,
		wroteQbo: outPath ?? null
	};
	if (args.includes('--json')) {
		console.log(JSON.stringify(summary, null, 2));
	} else {
		console.log(`qif-to-qbo-audit: ${summary.transactionCount} transactions | ${summary.splitTransactions} splits | credits ${summary.totalCredits} | debits ${summary.totalDebits} | net ${summary.netChange}`);
		console.log(`guards: ${summary.ol222RiskRows} OL-222 risk rows | ${summary.formulaRiskCells} CWE-1236 formula cells${outPath ? ` | wrote ${outPath}` : ''}`);
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main();
}
