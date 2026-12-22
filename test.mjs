import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQifText, compileQbo, sanitizeOfxText } from './cli.mjs';

test('parses Quicken apostrophe dates, splits, BigInt totals, and OL-222/CWE-1236 flags', () => {
	const sample = [
		'!Type:Bank',
		"D11/ 5'26",
		'T-189.45',
		'PAT&T Fiber & Wireless',
		'M=CMD|"calc"!A0',
		'SCategory:Internet',
		'$-120.00',
		'SCategory:Mobile',
		'$-69.45',
		'^',
		'D11/10/2026',
		'T1500.00',
		'PAcme Retainer',
		'^'
	].join('\n');

	const res = parseQifText(sample);
	assert.equal(res.transactionCount, 2);
	assert.equal(res.splitTransactions, 1);
	assert.equal(res.ol222RiskRows, 1);
	assert.equal(res.formulaRiskCells, 1);
	assert.equal(res.totalCredits, '1500.00');
	assert.equal(res.totalDebits, '-189.45');
	assert.equal(res.netChange, '1310.55');
	assert.equal(res.transactions[0].isoDate, '2026-11-05');
});

test('compiles valid OFX 1.02 SGML .QBO with CREDITCARD envelope, sign inversion, and deterministic FITIDs', () => {
	const qif = '!Type:CCard\nD11/01/2026\nT100.50\nPDelta Air Lines\n^\nD11/01/2026\nT100.50\nPDelta Air Lines\n^';
	const res = parseQifText(qif);
	const qbo = compileQbo(res, { bid: '3101', accountType: 'CREDITCARD', invertSigns: true });

	assert.ok(qbo.includes('OFXHEADER:100'));
	assert.ok(qbo.includes('<INTU.BID>3101'));
	assert.ok(qbo.includes('<CREDITCARDMSGSRSV1>'));
	assert.ok(qbo.includes('<TRNAMT>-100.50'));
	assert.ok(qbo.includes('<BALAMT>-201.00'));
	const fitIds = [...qbo.matchAll(/<FITID>([^\r\n]+)/g)].map((m) => m[1]);
	assert.equal(fitIds.length, 2);
	assert.notEqual(fitIds[0], fitIds[1]);
});

test('never splits &amp;/&lt;/&gt; SGML entities when truncating <NAME> to 32 chars', () => {
	const out = sanitizeOfxText('A'.repeat(30) + '&B', 32);
	assert.ok(out.length <= 32);
	assert.ok(!out.endsWith('&') && !out.endsWith('&a') && !out.endsWith('&am'));
	assert.equal(out, 'A'.repeat(30));
});
