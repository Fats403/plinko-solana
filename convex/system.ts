import { internalAction, internalMutation, query } from "./_generated/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";

const DEFAULT_TOKEN_VALUE_USD = 0.01;
const DEFAULT_MIN_DEPOSIT_SOL = 0.1;
const DEFAULT_MIN_WITHDRAW_SOL = 0.1;

function buildConfig(config: {
  solPriceUSD: number;
  tokenValueUSD: number;
  solToTokensRate: number;
  minDepositSOL: number;
  minWithdrawalSOL: number;
  lastPriceUpdate: number;
  lastDepositSignature: string;
}) {
  return {
    solPriceUSD: config.solPriceUSD,
    tokenValueUSD: config.tokenValueUSD,
    solToTokensRate: config.solToTokensRate,
    minDepositSOL: config.minDepositSOL,
    minWithdrawalSOL: config.minWithdrawalSOL,
    lastPriceUpdate: config.lastPriceUpdate,
    lastDepositSignature: config.lastDepositSignature,
  };
}

export const getConfig = query({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db.query("systemConfig").first();
    if (existing) {
      return buildConfig(existing);
    }
    return {
      solPriceUSD: 0,
      tokenValueUSD: DEFAULT_TOKEN_VALUE_USD,
      solToTokensRate: 0,
      minDepositSOL: DEFAULT_MIN_DEPOSIT_SOL,
      minWithdrawalSOL: DEFAULT_MIN_WITHDRAW_SOL,
      lastPriceUpdate: 0,
      lastDepositSignature: "",
    };
  },
});

// INTERNAL: Only called by updateSolPrice action and deposit monitoring
export const upsertConfig = internalMutation({
  args: {
    solPriceUSD: v.optional(v.number()),
    tokenValueUSD: v.optional(v.number()),
    solToTokensRate: v.optional(v.number()),
    minDepositSOL: v.optional(v.number()),
    minWithdrawalSOL: v.optional(v.number()),
    lastPriceUpdate: v.optional(v.number()),
    lastDepositSignature: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("systemConfig").first();
    const next = {
      solPriceUSD: args.solPriceUSD ?? existing?.solPriceUSD ?? 0,
      tokenValueUSD:
        args.tokenValueUSD ??
        existing?.tokenValueUSD ??
        DEFAULT_TOKEN_VALUE_USD,
      solToTokensRate: args.solToTokensRate ?? existing?.solToTokensRate ?? 0,
      minDepositSOL:
        args.minDepositSOL ??
        existing?.minDepositSOL ??
        DEFAULT_MIN_DEPOSIT_SOL,
      minWithdrawalSOL:
        args.minWithdrawalSOL ??
        existing?.minWithdrawalSOL ??
        DEFAULT_MIN_WITHDRAW_SOL,
      lastPriceUpdate: args.lastPriceUpdate ?? existing?.lastPriceUpdate ?? 0,
      lastDepositSignature:
        args.lastDepositSignature ?? existing?.lastDepositSignature ?? "",
    };

    if (existing) {
      await ctx.db.patch(existing._id, next);
      return existing._id;
    }

    return await ctx.db.insert("systemConfig", next);
  },
});

export const updateSolPrice = internalAction({
  args: {},
  handler: async (ctx) => {
    const baseUrl =
      process.env.COINGECKO_API_BASE ?? "https://api.coingecko.com/api/v3";
    const apiKey = process.env.COINGECKO_API_KEY;
    const endpoint = apiKey
      ? `${baseUrl}/simple/price?ids=solana&vs_currencies=usd&x_cg_demo_api_key=${apiKey}`
      : `${baseUrl}/simple/price?ids=solana&vs_currencies=usd`;
    let solPriceUSD = 0;

    const fallback = Number(process.env.SOL_PRICE_USD_FALLBACK || 0);
    try {
      const response = await fetch(endpoint);
      if (!response.ok) {
        console.warn("Failed to fetch SOL price", response.status);
        solPriceUSD = fallback;
      } else {
        const data = await response.json();
        solPriceUSD = data?.solana?.usd ?? 0;
      }
    } catch (error) {
      console.warn("Failed to fetch SOL price", error);
      solPriceUSD = fallback;
    }

    if (!solPriceUSD) {
      console.warn("SOL price missing; skipping update");
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const internalAny = internal as any;
    const config = await ctx.runQuery(internalAny.system.getConfig, {});
    const tokenValueUSD = config.tokenValueUSD || DEFAULT_TOKEN_VALUE_USD;
    const solToTokensRate =
      solPriceUSD > 0 ? solPriceUSD / tokenValueUSD : 0;

    await ctx.runMutation(internalAny.system.upsertConfig, {
      solPriceUSD,
      tokenValueUSD,
      solToTokensRate,
      lastPriceUpdate: Date.now(),
    });
  },
});
