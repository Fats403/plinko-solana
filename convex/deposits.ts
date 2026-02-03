import { internalAction, internalMutation, mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { LAMPORTS_PER_SOL, Connection, PublicKey } from "@solana/web3.js";
import { internal } from "./_generated/api";
import { validateSolanaAddress, isValidTransactionSignature } from "./lib/validation";
import { checkIdempotencyKey, storeIdempotencyKey, depositIdempotencyKey } from "./lib/idempotency";

export const listByWallet = query({
  args: { walletAddress: v.string() },
  handler: async (ctx, args) => {
    validateSolanaAddress(args.walletAddress, "walletAddress");
    return await ctx.db
      .query("deposits")
      .withIndex("by_createdAt", (q) => q.gt("createdAt", 0))
      .filter((q) => q.eq(q.field("walletAddress"), args.walletAddress))
      .order("desc")
      .take(20);
  },
});

export const createPendingDeposit = mutation({
  args: {
    walletAddress: v.string(),
    signature: v.string(),
    amountSOL: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Validate inputs
    validateSolanaAddress(args.walletAddress, "walletAddress");
    if (!args.signature || !isValidTransactionSignature(args.signature)) {
      throw new Error("Invalid transaction signature");
    }

    const existing = await ctx.db
      .query("deposits")
      .withIndex("by_signature", (q) => q.eq("signature", args.signature))
      .first();
    if (existing) {
      return existing._id;
    }

    const userId = await ctx.db
      .query("users")
      .withIndex("by_walletAddress", (q) =>
        q.eq("walletAddress", args.walletAddress)
      )
      .first()
      .then(async (user) => {
        if (user) return user._id;
        return await ctx.db.insert("users", {
          walletAddress: args.walletAddress,
          tokenBalance: 0,
          totalDeposited: 0,
          totalWithdrawn: 0,
          totalWagered: 0,
          gameNonce: 0,
          createdAt: Date.now(),
        });
      });

    return await ctx.db.insert("deposits", {
      userId,
      walletAddress: args.walletAddress,
      amountSOL: args.amountSOL ?? 0,
      amountTokens: 0,
      exchangeRate: 0,
      signature: args.signature,
      status: "pending",
      createdAt: Date.now(),
    });
  },
});

// INTERNAL: Only called by monitorDeposits action
export const confirmDeposit = internalMutation({
  args: {
    walletAddress: v.string(),
    amountSOL: v.number(),
    amountTokens: v.number(),
    exchangeRate: v.number(),
    signature: v.string(),
  },
  handler: async (ctx, args) => {
    // Idempotency check - prevent double-crediting
    const idempotencyKey = depositIdempotencyKey(args.signature);
    const idempotencyCheck = await checkIdempotencyKey(ctx, idempotencyKey);
    if (!idempotencyCheck.isNew) {
      return idempotencyCheck.result;
    }

    // Validate amounts
    if (args.amountSOL <= 0 || args.amountTokens <= 0) {
      throw new Error("Invalid deposit amounts");
    }

    const user =
      (await ctx.db
        .query("users")
        .withIndex("by_walletAddress", (q) =>
          q.eq("walletAddress", args.walletAddress)
        )
        .first()) ??
      (await ctx.db.insert("users", {
        walletAddress: args.walletAddress,
        tokenBalance: 0,
        totalDeposited: 0,
        totalWithdrawn: 0,
        totalWagered: 0,
        gameNonce: 0,
        createdAt: Date.now(),
      }).then(async (id) => await ctx.db.get(id)));

    if (!user) return null;

    const existing = await ctx.db
      .query("deposits")
      .withIndex("by_signature", (q) => q.eq("signature", args.signature))
      .first();

    if (existing && existing.status === "confirmed") {
      // Already confirmed, store in idempotency and return
      await storeIdempotencyKey(ctx, idempotencyKey, existing._id);
      return existing._id;
    }

    await ctx.db.patch(user._id, {
      tokenBalance: user.tokenBalance + args.amountTokens,
      totalDeposited: user.totalDeposited + args.amountTokens,
    });

    let depositId;
    if (existing) {
      await ctx.db.patch(existing._id, {
        userId: user._id,
        walletAddress: args.walletAddress,
        amountSOL: args.amountSOL,
        amountTokens: args.amountTokens,
        exchangeRate: args.exchangeRate,
        status: "confirmed",
      });
      depositId = existing._id;
    } else {
      depositId = await ctx.db.insert("deposits", {
        userId: user._id,
        walletAddress: args.walletAddress,
        amountSOL: args.amountSOL,
        amountTokens: args.amountTokens,
        exchangeRate: args.exchangeRate,
        signature: args.signature,
        status: "confirmed",
        createdAt: Date.now(),
      });
    }

    // Store idempotency key
    await storeIdempotencyKey(ctx, idempotencyKey, depositId);
    return depositId;
  },
});

export const monitorDeposits = internalAction({
  args: {},
  handler: async (ctx) => {
    const vaultAddress = process.env.VAULT_ADDRESS;
    const rpcUrl =
      process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";

    if (!vaultAddress) {
      throw new Error("Missing VAULT_ADDRESS");
    }

    const connection = new Connection(rpcUrl, "confirmed");
    const vaultPublicKey = new PublicKey(vaultAddress);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const internalAny = internal as any;
    const config = await ctx.runQuery(internalAny.system.getConfig, {});
    const signatures = await connection.getSignaturesForAddress(
      vaultPublicKey,
      config.lastDepositSignature
        ? { until: config.lastDepositSignature, limit: 50 }
        : { limit: 50 }
    );

    if (signatures.length === 0) {
      return;
    }

    if (config.solPriceUSD <= 0) {
      return;
    }

    let newestSignature = config.lastDepositSignature;
    const ordered = [...signatures].reverse();

    for (const sig of ordered) {
      const tx = await connection.getParsedTransaction(sig.signature, {
        maxSupportedTransactionVersion: 0,
      });

      if (!tx || tx.meta?.err) {
        newestSignature = sig.signature;
        continue;
      }

      const instructions = tx.transaction.message.instructions;
      const transfer = instructions.find((instruction) => {
        if ("parsed" in instruction) {
          return (
            instruction.program === "system" &&
            instruction.parsed?.type === "transfer" &&
            instruction.parsed?.info?.destination === vaultAddress
          );
        }
        return false;
      });

      if (!transfer || !("parsed" in transfer)) {
        newestSignature = sig.signature;
        continue;
      }

      const info = transfer.parsed.info as {
        source: string;
        destination: string;
        lamports: number;
      };

      const amountSOL = info.lamports / LAMPORTS_PER_SOL;
      const solPriceUSD = config.solPriceUSD;
      const tokenValueUSD = config.tokenValueUSD || 0.01;
      const amountTokens = (amountSOL * solPriceUSD) / tokenValueUSD;

      await ctx.runMutation(internalAny.deposits.confirmDeposit, {
        walletAddress: info.source,
        amountSOL,
        amountTokens,
        exchangeRate: solPriceUSD,
        signature: sig.signature,
      });

      newestSignature = sig.signature;
    }

    if (newestSignature && newestSignature !== config.lastDepositSignature) {
      await ctx.runMutation(internalAny.system.upsertConfig, {
        lastDepositSignature: newestSignature,
      });
    }
  },
});
