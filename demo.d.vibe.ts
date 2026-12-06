import { Brand } from "effect";
export type PayoutId = string & Brand.Brand<"/work/repo/demo.vibe#PayoutId">;
export declare const PayoutId: import("vibelang-runtime").NominalBrand<PayoutId, string>;
import * as __lv from "ledgervibe";
export declare const Marketplace = "Marketplace";
export declare const USD: __lv.Currency<"USD">;
export declare const Cash: Readonly<{
    readonly name: "Cash";
    readonly kind: "asset";
    readonly allowNegative: false;
}>;
export declare const MerchantPayable: Readonly<{
    readonly name: "MerchantPayable";
    readonly kind: "liability";
    readonly allowNegative: false;
}>;
export declare const PlatformRevenue: Readonly<{
    readonly name: "PlatformRevenue";
    readonly kind: "revenue";
    readonly allowNegative: false;
}>;
export declare const Reserve: Readonly<{
    readonly name: "Reserve";
    readonly kind: "liability";
    readonly allowNegative: false;
}>;
export declare const trialBalanceZero: import("effect/Effect").Effect<{
    history: readonly __lv.Journal[];
    balances: {
        account: __lv.Account;
        currency: string;
        balance: bigint;
    }[];
    trialBalance: Record<string, bigint>;
}, __lv.Failure, __lv.LedgerStore>;
export declare function checkout<C extends string>(idempotencyKey: string, __amount: __lv.Money<C>, __fee: __lv.Money<NoInfer<C>>): import("effect/Effect").Effect<__lv.Journal, __lv.Failure, __lv.LedgerStore>;
export declare function payout<C extends string>(idempotencyKey: PayoutId, __amount: __lv.PositiveMoney<C>): import("effect/Effect").Effect<__lv.Journal, __lv.Failure, __lv.LedgerStore>;
export declare function fullRefund<C extends string>(idempotencyKey: string, __amount: __lv.Money<C>, __fee: __lv.Money<NoInfer<C>>): import("effect/Effect").Effect<__lv.Journal, __lv.Failure, __lv.LedgerStore>;
export declare function partialRefund<C extends string>(idempotencyKey: string, __amount: __lv.Money<C>): import("effect/Effect").Effect<__lv.Journal, __lv.Failure, __lv.LedgerStore>;
export declare function reserveChargeback<C extends string>(idempotencyKey: string, __amount: __lv.Money<C>): import("effect/Effect").Effect<__lv.Journal, __lv.Failure, __lv.LedgerStore>;
