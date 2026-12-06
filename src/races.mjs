import { Effect, Ref, Schema } from "effect";
import * as Fuzz from "vibelang-runtime/experimental/Fuzz";
import * as FuzzSimulation from "vibelang-runtime/experimental/FuzzSimulation";
import { memoryLayer, report } from "ledgervibe";

const amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const pair = Schema.Tuple([amount, amount]);
const naive = ([a, b]) =>
  Effect.gen(function* () {
    const cash = yield* Ref.make(100),
      paid = yield* Ref.make(0);
    const withdraw = (n) =>
      Effect.gen(function* () {
        const balance = yield* Ref.get(cash);
        if (balance < n) return;
        yield* Ref.set(cash, balance - n);
        yield* Ref.update(paid, (x) => x + n);
      });
    yield* Effect.all([withdraw(a), withdraw(b)], { concurrency: 2 });
    return (yield* Ref.get(cash)) + (yield* Ref.get(paid)) === 100;
  });
export async function races({ checkout, payout, USD, PayoutId }) {
  const atomic = ([a, b]) =>
    Effect.gen(function* () {
      yield* checkout("opening", USD.money(100n), USD.money(0n));
      const withdraw = (key, n) =>
        payout(PayoutId(key), USD.positive(BigInt(n))).pipe(
          Effect.catchTag("InsufficientFunds", () => Effect.succeed(null)),
        );
      const [one, two, retry] = yield* Effect.all(
        [withdraw("a", a), withdraw("b", b), withdraw("a", a)],
        { concurrency: 3 },
      );
      const { history, balances, trialBalance } = yield* report;
      const paid = (one ? BigInt(a) : 0n) + (two ? BigInt(b) : 0n);
      return (
        Boolean(one || two) &&
        one?.sequence === retry?.sequence &&
        history.length === 1 + Number(!!one) + Number(!!two) &&
        new Set(history.map((j) => j.key)).size === history.length &&
        trialBalance.USD === 0n &&
        balances.every((x) => x.balance >= 0n) &&
        ["Cash", "MerchantPayable"].every(
          (name) =>
            balances.find((x) => x.account.name === name)?.balance ===
            100n - paid,
        ) &&
        (a + b > 100 ? !(one && two) : !!one && !!two)
      );
    }).pipe(Effect.provide(memoryLayer));
  const run = (property) =>
    Effect.runPromise(
      Fuzz.run(pair, property, {
        seed: 1,
        executions: 2000,
        execution: FuzzSimulation.execution(),
      }),
    );
  const lost = await run(naive);
  console.log(
    "naive",
    lost._tag,
    lost.findings?.[0]?.input,
    lost.findings?.[0]?.replay,
  );
  const safe = await run(atomic);
  console.log("serialized", safe);
  if (
    lost._tag !== "Falsified" ||
    lost.findings[0].input.join(",") !== "1,1" ||
    safe._tag !== "Passed" ||
    safe.stats.executions !== 2000 ||
    safe.stats.discards !== 0
  )
    throw Error("Race campaign failed");
}
