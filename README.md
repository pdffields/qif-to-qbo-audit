# qif-to-qbo-audit

Zero-dependency MIT Node.js CLI for parsing Quicken `.QIF` ledgers (`!Type:Bank`, `!Type:CCard`, `!Type:Cash`, `!Type:Oth A`, `!Type:Oth L`), auditing QuickBooks `OL-222` SGML character risks and OWASP CWE-1236 formula payloads with exact `BigInt` cent arithmetic, and compiling QuickBooks Web Connect `.QBO` (`OFX 1.02 SGML`) files.

Need an interactive browser-local workbench with 2-sheet Excel reconciliation, visual split inspection, and live OL-222 / OL-332 validation with zero file uploads? Try the free preview at https://www.pdffields.com/qif-to-qbo

## Usage

```bash
node qif-to-qbo-audit/cli.mjs ledger.qif
node qif-to-qbo-audit/cli.mjs ledger.qif --json
node qif-to-qbo-audit/cli.mjs ledger.qif --bid 10898 --type CHECKING --out ledger-webconnect.qbo
node qif-to-qbo-audit/cli.mjs creditcard.qif --bid 3101 --type CREDITCARD --invert-signs --out card.qbo
```

## Features

- Parses Quicken apostrophe dates (`11/ 5'26`) and 4-digit dates (`11/05/2026`)
- Exact `BigInt` integer-cent totals (no IEEE-754 floating-point drift)
- Deterministic collision-free `FITID` generation (`YYYYMMDD-<8-hex>-<seq>`, `<= 32` chars)
- QuickBooks `OL-222` US-ASCII sanitization with entity-safe truncation (`<= 32` `<NAME>`, `<= 255` `<MEMO>`)
- Detects split transactions (`S`/`E`/`$`) and OWASP CWE-1236 spreadsheet formula risks

## Test

```bash
npm test
```

## License

MIT
