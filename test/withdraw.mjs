import { workerData, parentPort } from "node:worker_threads";
import { Effect } from "effect";
import { sqliteLayer } from "ledgervibe";
import { payout, USD, PayoutId } from "../dist/examples/marketplace.ledger.js";
const { path, key } = workerData;
const transfer = Effect.gen(function* () {
  parentPort.postMessage("ready");
  yield* Effect.promise(
    () => new Promise((resolve) => parentPort.once("message", resolve)),
  );
  return yield* payout(PayoutId(key), USD.positive(80n)).pipe(
    Effect.match({ onSuccess: (j) => j.key, onFailure: (e) => e._tag }),
  );
});
parentPort.postMessage(
  await Effect.runPromise(transfer.pipe(Effect.provide(sqliteLayer(path)))),
);
