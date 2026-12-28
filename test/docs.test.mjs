import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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
  const source = readFileSync(fileName, "utf8");
  const { diagnostics } = lower({ fileName, source });
  assert.ok(diagnostics.some(d => d.code === "LV1001" && d.line === 7),
    JSON.stringify(diagnostics));
});
