---
name: ledgervibe
description: Write and verify .ledger VibeLang modules for double-entry journals, typed money, FX clearing and idempotent settlements on Effect 4.
---

# LedgerVibe

Run Node 26.15.1. In this checkout use `npm ci` then `node bin/ledgervibe.mjs`. In a consuming ESM project use the installed `ledgervibe` bin. Read [the grammar](docs/language.md) and start with [marketplace](examples/marketplace.ledger).

1. Name the asset and its counter-account. Declare each currency and account once. Use bigint minor units, including in application code. Construct values with `USD.money(125n)` or `USD.positive(125n)`.
2. Give every entry a stable string or branded string `idempotencyKey`. Persist it across retries. Changing the economic payload requires a new key.
3. Write debits and credits per currency. Use `requires` for business guards. Allocate rounding remainders explicitly. For FX, post both position legs. Keep provider I/O outside posting expressions.
4. Run `ledgervibe check book.ledger`. Fix LV1001 by accounting for the named residual. Resolve LV1002 at the currency boundary. Never silence a mismatch with a cast.
5. Run `ledgervibe build book.ledger`. Import from `./dist/book.ledger.js`. Provide one shared memoryLayer or sqliteLayer(path) around the whole workflow. Check report.history, balances and trialBalance in scenario tests.
6. Run `ledgervibe verify book.ledger` for static checks plus the reference marketplace race. Add targeted concurrent tests for new business rules. In this checkout run `npm test` too.

Use payoutSaga only with an idempotent provider. The two-argument form attempts reversal on every failure or interruption. If outcomes can be ambiguous, pass `{ isDecline }` as the third argument and match only confirmed declines. Reconcile unknown outcomes by journal key. A failed reversal needs operator attention. Inspect `cause.reasons` on the failed Exit for both errors.

## Behaviors checked by the test suite

<!-- smithers:examples -->
- A posting that leaves a residual fee fails the balance check. The compiler reports `LV1001`. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/docs.test.mjs#L28)
- The README checkout accepts a fee equal to the amount. A larger fee fails without changing the journal. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/docs.test.mjs#L38)
- Opposite USD and EUR residuals each produce LV1001. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/compiler.test.mjs#L90)
- The CLI lists invalid inputs in argument order without generating files. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/cli.test.mjs#L143)
- After reopening SQLite, retrying a sale returns its original sequence. A failed refund adds no entry. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/runtime.test.mjs#L266)
- The schedule campaign finds a lost update in the naive withdrawal and checks 2,000 marketplace races. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/concurrency.test.mjs#L4)
<!-- tests 47082e5ae42d29fab1e9c0d831b766b8137de44a08ec37c948fc359d4072544a -->
<!-- /smithers:examples -->
