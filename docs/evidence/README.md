# Verification record

The baseline is [6c287b0](https://github.com/roninjin10/ledgervibe/commit/6c287b0). A Cloudflare Linux container with four vCPUs and Node 24 ran `npm ci`, `npm test` and `bash test/package.sh`. The checked-in [verification output](verify.txt) comes from a fresh sandbox run. The [CI history](https://github.com/roninjin10/ledgervibe/actions/workflows/ci.yml) records subsequent runs.

## What was tested

- The compiler rejects missing credits, cross-currency legs, empty entries, unknown and duplicate accounts, missing keys and negative constants. Real Vibe diagnostics locate a TypeScript mismatch at line 5, column 14. A TypeScript consumer checks the generated public interface.
- Both layers handle amounts above Number.MAX_SAFE_INTEGER, duplicate retries, conflicts, rollback, refunds, reserves, balanced FX, compensation and a second reversal. A file-backed database survives closing and reopening.
- Three worker threads open separate connections to the same SQLite database and wait for a start signal. Each tries to pay 80 units from 100. Two use the same key. Exactly one journal follows the opening entry, cash ends at 20, the winning key deduplicates, and the other key fails with InsufficientFunds.
- A freshly installed tarball runs all five CLI commands and executes a generated sale in a separate ESM project.

## Reproduce the schedule campaign

Run `npm run verify` after `npm ci`. The CLI enables experimental builtins. [The property](../../src/races.mjs) calls the VibeLang runtime's Fuzz and FuzzSimulation modules. Fuzz mutates inputs and schedule tapes with seed 1. The printed replay token identifies the naive counterexample.

The naive withdrawal reads a Ref, checks it, writes a new balance, then increments paid. Both fibers can read 100 before either writes. With the minimized pair [1, 1], both write 99 and the two payments total 2. The sum is 101.

Each safe evaluation starts with a fresh memory layer, checks out 100 and races two generated payouts plus a duplicate of the first. The property independently checks successful payments against cash and payable balances, unique journal keys, retry sequences, solvency, the number of commits, and zero trial balance. It also requires both payments to succeed when affordable. The harness fails unless the naive case is falsified and the safe campaign passes 2,000 executions with zero discards.

These are bounded randomized executions. Schedule tapes can repeat. They supply regression evidence for the generated marketplace and in-memory service. Static conservation follows from coefficient cancellation, and real SQLite contention is tested separately.

## Checks in the current checkout

The historical run above has its own revision. Run `npm ci` and `npm test` to check the examples below at the current revision.

<!-- smithers:examples -->
- Opposite USD and EUR residuals each produce LV1001. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/compiler.test.mjs#L90)
- After reopening SQLite, retrying a sale returns its original sequence. A failed refund adds no entry. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/runtime.test.mjs#L266)
- Three SQLite connections compete for 100 units. One 80-unit withdrawal posts and leaves 20. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/sqlite.test.mjs#L11)
- Generated histories on memory match an independent ledger and unwind to zero. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/history.test.mjs#L117)
- Generated histories on sqlite match an independent ledger and unwind to zero. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/history.test.mjs#L117)
- The schedule campaign finds a lost update in the naive withdrawal and checks 2,000 marketplace races. [Test](https://github.com/roninjin10/ledgervibe/blob/main/test/concurrency.test.mjs#L4)
<!-- tests 005b7927505828eacaedd36ebdab05b0aa31a9cfa8711b894bc20b45c67748f7 -->
<!-- /smithers:examples -->
