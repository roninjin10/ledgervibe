import test from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { report, sqliteLayer } from "ledgervibe";
import { checkout, USD } from "../dist/examples/marketplace.ledger.js";
test(
  "independent SQLite connections contend for the same funds",
  { timeout: 30000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "lv-workers-")),
      path = join(dir, "book.db");
    const db = (effect) =>
      Effect.runPromise(effect.pipe(Effect.provide(sqliteLayer(path))));
    const workers = [];
    try {
      await db(checkout("seed", USD.money(100n), USD.money(0n)));
      for (const key of ["one", "two", "one"])
        workers.push(
          new Worker(new URL("./withdraw.mjs", import.meta.url), {
            workerData: { path, key },
          }),
        );
      await Promise.all(
        workers.map(async (w) =>
          assert.deepEqual(await once(w, "message"), ["ready"]),
        ),
      );
      const results = await Promise.all(
        workers.map((w) => {
          const r = once(w, "message");
          w.postMessage("go");
          return r.then(([v]) => v);
        }),
      );
      const r = await db(report);
      assert.equal(r.history.length, 2);
      const winner = r.history[1].key;
      assert.deepEqual(
        results,
        ["one", "two", "one"].map((k) =>
          k === winner ? k : "InsufficientFunds",
        ),
      );
      assert.equal(
        r.balances.find((x) => x.account.name === "Cash").balance,
        20n,
      );
      assert.equal(r.trialBalance.USD, 0n);
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
      rmSync(dir, { recursive: true });
    }
  },
);
