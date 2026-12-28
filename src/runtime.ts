import { Cause, Context, Data, Effect, Layer, Semaphore } from "effect";
import { DatabaseSync } from "node:sqlite";

declare const unit: unique symbol;
declare const positive: unique symbol;
export type Money<C extends string> = Readonly<{
  currency: C;
  units: bigint & { readonly [unit]: C };
}>;
export type PositiveMoney<C extends string> = Money<C> & {
  readonly [positive]: true;
};
export interface Currency<C extends string> {
  readonly code: C;
  readonly decimals: number;
  readonly minor: string;
  money(units: bigint): Money<C>;
  positive(units: bigint): PositiveMoney<C>;
}
export function currency<const C extends string>(
  code: C,
  decimals: number,
  minor: string,
): Currency<C> {
  const money = (units: bigint): Money<C> => {
    if (typeof units !== "bigint")
      throw new TypeError("Expected bigint minor units");
    return Object.freeze({ currency: code, units }) as Money<C>;
  };
  return Object.freeze({
    code,
    decimals,
    minor,
    money,
    positive(units: bigint) {
      if (units <= 0n) throw new RangeError("Expected positive money");
      return money(units) as PositiveMoney<C>;
    },
  });
}
export type Account = Readonly<{
  name: string;
  kind: "asset" | "expense" | "equity" | "liability" | "revenue";
  allowNegative: boolean;
}>;
export type Leg = Readonly<{
  account: Account;
  currency: string;
  side: "debit" | "credit";
  amount: bigint;
}>;
export type Posting = Readonly<{
  key: string;
  name: string;
  legs: readonly Leg[];
  inputs?: readonly Money<string>[];
  reversalOf?: string;
}>;
export type Journal = Posting & { readonly sequence: number };
export class InsufficientFunds extends Data.TaggedError("InsufficientFunds")<{
  account: string;
  currency: string;
  balance: bigint;
}> {}
export class IdempotencyConflict extends Data.TaggedError(
  "IdempotencyConflict",
)<{ key: string }> {}
export class InvalidPosting extends Data.TaggedError("InvalidPosting")<{
  reason: string;
}> {}
export class StorageFailure extends Data.TaggedError("StorageFailure")<{
  cause: unknown;
}> {}
export type Failure =
  InsufficientFunds | IdempotencyConflict | InvalidPosting | StorageFailure;
const invalid = (reason: string): never => {
  throw new InvalidPosting({ reason });
};
const failure = (cause: unknown): Failure =>
  cause instanceof InsufficientFunds ||
  cause instanceof IdempotencyConflict ||
  cause instanceof InvalidPosting
    ? cause
    : new StorageFailure({ cause });
const encode = (p: Posting) =>
  JSON.stringify(p, (_, v) => (typeof v === "bigint" ? v.toString() : v));
function normalizeMoney(input: Money<string>): Money<string> {
  if (!input) invalid("Invalid money");
  const { currency, units } = input;
  if (typeof units !== "bigint" || typeof currency !== "string")
    invalid("Invalid money");
  return { currency, units };
}
function normalize(p: Posting): Posting {
  if (
    !p ||
    typeof p !== "object" ||
    Array.isArray(p) ||
    typeof p.key !== "string" ||
    !p.key.trim() ||
    typeof p.name !== "string" ||
    !p.name.trim() ||
    !Array.isArray(p.legs) ||
    !p.legs.length
  )
    invalid("Empty key, name or journal");
  // Array.from visits holes too. A skipped hole would persist as null in SQLite.
  const legs = Array.from(p.legs, (leg) => {
    if (!leg?.account) invalid("Invalid journal leg");
    const { currency, side, amount } = leg;
    const { name, kind, allowNegative } = leg.account;
    if (
      typeof name !== "string" ||
      !name ||
      !["asset", "expense", "equity", "liability", "revenue"].includes(kind) ||
      typeof allowNegative !== "boolean" ||
      typeof currency !== "string" ||
      !currency ||
      !["debit", "credit"].includes(side) ||
      typeof amount !== "bigint" ||
      amount < 0n
    )
      invalid("Invalid journal leg");
    return { account: { name, kind, allowNegative }, currency, side, amount };
  });
  const rawInputs = p.inputs;
  if (rawInputs !== undefined && !Array.isArray(rawInputs))
    invalid("Invalid money");
  const inputs =
    rawInputs === undefined ? undefined : Array.from(rawInputs, normalizeMoney);
  return {
    key: p.key,
    name: p.name,
    legs,
    ...(inputs ? { inputs } : {}),
    ...(p.reversalOf !== undefined ? { reversalOf: p.reversalOf } : {}),
  };
}
const reverse = (j: Journal): Posting => ({
  key: "@void/" + j.key,
  name: "voidEntry",
  reversalOf: j.key,
  legs: j.legs.map((l) => ({
    ...l,
    side: l.side === "credit" ? "debit" : "credit",
  })),
});
function audit(history: readonly Journal[]) {
  const accounts = new Map<string, Account>();
  const balances = new Map<
    string,
    { account: Account; currency: string; balance: bigint }
  >();
  const trial = new Map<string, bigint>();
  for (const j of history) {
    for (const { account, currency, amount, side } of j.legs) {
      const prior = accounts.get(account.name);
      if (
        prior &&
        (prior.kind !== account.kind ||
          prior.allowNegative !== account.allowNegative)
      )
        invalid("Chart changed: " + account.name);
      accounts.set(account.name, account);
      const id = JSON.stringify([currency, account.name]);
      const row = balances.get(id) ?? { account, currency, balance: 0n };
      const signed = side === "debit" ? amount : -amount;
      row.balance +=
        account.kind === "asset" || account.kind === "expense"
          ? signed
          : -signed;
      balances.set(id, row);
      trial.set(currency, (trial.get(currency) ?? 0n) + signed);
    }
    for (const [code, total] of trial)
      if (total !== 0n) invalid("Unbalanced " + code);
    for (const { account, currency, balance } of balances.values())
      if (!account.allowNegative && balance < 0n)
        throw new InsufficientFunds({
          account: account.name,
          currency,
          balance,
        });
  }
  return {
    history,
    balances: Array.from(balances.values()),
    trialBalance: Object.fromEntries(trial) as Record<string, bigint>,
  };
}
export type Report = ReturnType<typeof audit>;
type Store = {
  post: (p: Posting) => Effect.Effect<Journal, Failure>;
  voidEntry: (key: string) => Effect.Effect<Journal, Failure>;
  report: Effect.Effect<Report, Failure>;
};
export class LedgerStore extends Context.Service<LedgerStore, Store>()(
  "ledgervibe/LedgerStore",
) {}
function engine(db?: DatabaseSync): Store {
  db?.exec(
    "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS journal(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,payload TEXT NOT NULL)",
  );
  const lock = Semaphore.makeUnsafe(1);
  let memory: Journal[] = [];
  const read = (): Journal[] =>
    db
      ? db
          .prepare("SELECT payload FROM journal ORDER BY seq")
          .all()
          .map((r) =>
            JSON.parse(String(r.payload), (k, v) =>
              k === "amount" || k === "units" ? BigInt(v) : v,
            ),
          )
      : structuredClone(memory);
  function transaction(resolve: (history: readonly Journal[]) => Posting) {
    return lock.withPermits(1)(
      Effect.try({
        try: () => {
          db?.exec("BEGIN IMMEDIATE");
          try {
            const history = read();
            const p = resolve(history);
            const existing = history.find((j) => j.key === p.key);
            if (existing && encode(normalize(existing)) !== encode(p))
              throw new IdempotencyConflict({ key: p.key });
            const journal = existing ?? { ...p, sequence: history.length + 1 };
            if (!existing) {
              history.push(journal);
              audit(history);
              if (db)
                db.prepare("INSERT INTO journal (id,payload) VALUES (?,?)").run(
                  p.key,
                  encode(journal),
                );
              else memory = structuredClone(history);
            }
            db?.exec("COMMIT");
            return journal;
          } catch (error) {
            if (db?.isTransaction) db.exec("ROLLBACK");
            throw error;
          }
        },
        catch: failure,
      }),
    );
  }
  return {
    post: (input) =>
      transaction(() => {
        const p = normalize(input);
        if (p.reversalOf !== undefined || p.key.startsWith("@void/"))
          invalid("Reserved reversal");
        return p;
      }),
    voidEntry: (key) =>
      transaction((history) => {
        if (typeof key !== "string" || !key.trim())
          invalid("Invalid original key");
        const original = history.find((j) => j.key === key && !j.reversalOf);
        return normalize(reverse(original ?? invalid("Unknown original")));
      }),
    report: lock.withPermits(1)(
      Effect.try({ try: () => audit(read()), catch: failure }),
    ),
  };
}
export const memoryLayer = Layer.effect(
  LedgerStore,
  Effect.sync(() => engine()),
);
export const sqliteLayer = (path: string) =>
  Layer.effect(
    LedgerStore,
    Effect.flatMap(
      Effect.acquireRelease(
        Effect.try({ try: () => new DatabaseSync(path), catch: failure }),
        (db) => Effect.sync(() => db.close()),
      ),
      (db) => Effect.try({ try: () => engine(db), catch: failure }),
    ),
  );
export const post = (p: Posting) =>
  Effect.flatMap(LedgerStore, (s) => s.post(p));
export const voidEntry = (key: string) =>
  Effect.flatMap(LedgerStore, (s) => s.voidEntry(key));
export const report = Effect.flatMap(LedgerStore, (s) => s.report);
export const settle = (p: Posting, condition: boolean) =>
  condition
    ? post(p)
    : Effect.fail(new InvalidPosting({ reason: "Entry precondition failed" }));
/**
 * By default every provider failure or interruption triggers a reversal.
 * Supply isDecline to compensate only a single confirmed typed failure and
 * leave uncertain outcomes posted for reconciliation.
 */
export function payoutSaga<A, E, R>(
  posting: Effect.Effect<Journal, Failure, LedgerStore>,
  provider: (journal: Journal) => Effect.Effect<A, E, R>,
  options?: { readonly isDecline: (error: E) => boolean },
) {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const j = yield* posting;
      const { key } = j;
      if ((yield* report).history.some((row) => row.reversalOf === key))
        return yield* Effect.fail(
          new InvalidPosting({ reason: "Already reversed" }),
        );
      return yield* restore(Effect.suspend(() => provider(j))).pipe(
        Effect.catchCause((cause) => {
          if (options) {
            const [reason] = cause.reasons;
            if (
              cause.reasons.length !== 1 ||
              !Cause.isFailReason(reason) ||
              !options.isDecline(reason.error)
            )
              return Effect.failCause(cause);
          }
          return Effect.matchCauseEffect(voidEntry(key), {
            onFailure: (reversal) =>
              Effect.failCause(Cause.combine(cause, reversal)),
            onSuccess: () => Effect.failCause(cause),
          });
        }),
      );
    }),
  );
}
