import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import { memoryLayer, report } from "ledgervibe";
import test from "node:test";
import { lower } from "../src/compiler.mjs";

test("the documented .ledger examples lower to VibeLang without diagnostics", () => {
  const examples = readdirSync("examples").filter(name => name.endsWith(".ledger"));
  const guide = readFileSync("README.md", "utf8");
  for (const file of ["fx-treasury.ledger", "marketplace.ledger", "subscription-billing.ledger"]) {
    assert.ok(guide.includes(file), "missing README example " + file);
    assert.ok(examples.includes(file), "missing example file " + file);
  }
  for (const name of examples) {
    const fileName = "examples/" + name;
    const source = readFileSync(fileName, "utf8");
    const result = lower({ fileName, source });
    assert.deepEqual(result.diagnostics, [], fileName);
    assert.ok(result.code.trim(), fileName);
    assert.notEqual(result.code, source, fileName);
  }
});

test("Docs: A posting that leaves a residual fee fails the balance check. The compiler reports `LV1001`.", () => {
  const fileName = "test/fixtures/bad-unbalanced.ledger";
  const result = spawnSync(process.execPath, ["bin/ledgervibe.mjs", "check", fileName], { encoding: "utf8" });
  const expected = fileName + "(7,1): LV1001 broken [USD] debit - credit residual: fee\n";
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, expected);
  assert.ok(readFileSync("README.md", "utf8").includes("\n" + expected + "```"));
});

test("Docs: The README checkout accepts a fee equal to the amount. A larger fee fails without changing the journal.", async (t) => {
  const readme = readFileSync("README.md", "utf8");
  const example = readme.match(/^```ts\n(currency USD [\s\S]*?)^```$/m);
  assert.ok(example, "missing README ledger declaration");
  const dir = mkdtempSync("verify-docs-");
  const out = join("dist", dir);
  t.after(() => {
    for (const path of [dir, out]) rmSync(path, { recursive: true, force: true });
  });
  const file = join(dir, "readme.ledger");
  writeFileSync(file, example[1]);
  execFileSync(process.execPath, ["bin/ledgervibe.mjs", "build", file]);
  const { checkout, USD } = await import(pathToFileURL(join(out, "readme.ledger.js")));
  await Effect.runPromise(Effect.gen(function* () {
    const sale = checkout("sale", USD.money(8n), USD.money(1n));
    const receipt = yield* sale;
    assert.deepEqual(yield* sale, receipt);
    const audit = yield* report;
    assert.equal(audit.history.length, 1);
    assert.equal(audit.trialBalance.USD, 0n);
    assert.deepEqual(Object.fromEntries(audit.balances.map(({ account, balance }) => [account.name, balance])),
      { Cash: 8n, MerchantPayable: 7n, PlatformRevenue: 1n });
    yield* checkout("equal", USD.money(2n), USD.money(2n));
    const before = yield* report;
    assert.equal(before.history.length, 2);
    const failure = yield* Effect.flip(checkout("too-high", USD.money(1n), USD.money(2n)));
    assert.equal(failure._tag, "InvalidPosting");
    assert.equal(failure.reason, "Entry precondition failed");
    assert.deepEqual(yield* report, before);
  }).pipe(Effect.provide(memoryLayer)));
});
