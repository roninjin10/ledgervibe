import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { lower } from "ledgervibe/compiler";

const cli = resolve("bin/ledgervibe.mjs");
function scratch(t) {
  const dir = fs.mkdtempSync(resolve(".ledgervibe-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function check(cwd, ...files) {
  return spawnSync(process.execPath, [cli, "check", ...files], {
    cwd,
    encoding: "utf8",
    timeout: 15000,
  });
}

test("same-named modules use their own diagnostic columns", (t) => {
  const dir = scratch(t);
  fs.mkdirSync(join(dir, "sub"));
  fs.writeFileSync(join(dir, "book.ledger"), "export const ok = true\n");
  fs.copyFileSync(
    "test/fixtures/bad-type.ledger",
    join(dir, "sub/book.ledger"),
  );
  for (const files of [
    ["book.ledger", "sub/book.ledger"],
    ["sub/book.ledger", "book.ledger"],
  ]) {
    const result = check(dir, ...files);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sub[/\\]book\.ledger\(5,14\).*TS2322/);
  }
});

const prefix = `account Cash<C: Currency> { kind asset }
account Due<C: Currency> { kind liability }
entry pay<C: Currency>(idempotencyKey: string, ok: Money<C>, lv: Money<C>)`;
const legs = `{
 debit Cash<C> ok + lv
 credit Due<C> lv + ok
}`;
test("money names do not collide with generated helpers", (t) => {
  const dir = scratch(t);
  fs.writeFileSync(join(dir, "book.ledger"), prefix + " " + legs);
  const result = check(dir, "book.ledger");
  assert.equal(result.status, 0, result.stderr);
});

test("guards retain template text and interpolations", (t) => {
  const guard = "idempotencyKey.startsWith(`sale-${ok}//`)";
  const source = prefix + "\n requires " + guard + " // comment\n " + legs;
  const result = lower({ source });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.code.includes(guard));
  const dir = scratch(t);
  fs.writeFileSync(join(dir, "book.ledger"), source);
  const checked = check(dir, "book.ledger");
  assert.equal(checked.status, 0, checked.stderr);
});

test(
  "Ctrl-C removes only our temporary files and allows a retry",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = scratch(t);
    const stub = join(dir, "stub");
    fs.writeFileSync(join(dir, "book.ledger"), "export const ok = true\n");
    fs.writeFileSync(stub, "#!/bin/sh\ntouch ready\nexec sleep 10\n", {
      mode: 0o700,
    });
    const args = [cli, "check", "book.ledger"];
    const child = spawn(process.execPath, args, {
      cwd: dir,
      detached: true,
      env: { ...process.env, VIBELANG_BINARY: stub },
    });
    const exit = once(child, "exit");
    try {
      for (
        let i = 0;
        i < 300 &&
        child.exitCode === null &&
        !fs.existsSync(join(dir, "ready"));
        i++
      )
        await delay(20);
      assert.ok(fs.existsSync(join(dir, "ready")));
      process.kill(-child.pid, "SIGINT");
      const [status, signal] = await exit;
      assert.ok(signal === "SIGINT" || status === 130);
      assert.deepEqual(fs.readdirSync(dir).sort(), [
        "book.ledger",
        "ready",
        "stub",
      ]);
      const retry = check(dir, "book.ledger");
      assert.equal(retry.status, 0, retry.stderr);
      fs.writeFileSync(join(dir, "book.ledger.vibe"), "owned");
      assert.equal(check(dir, "book.ledger").status, 1);
      assert.equal(
        fs.readFileSync(join(dir, "book.ledger.vibe"), "utf8"),
        "owned",
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        process.kill(-child.pid, "SIGKILL");
    }
  },
);
