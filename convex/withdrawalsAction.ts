"use node";

import { action } from "./_generated/server";
import { v } from "convex/values";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import bs58 from "bs58";
import { internal } from "./_generated/api";

// Validation helper
const SOLANA_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
function isValidSolanaAddress(address: string): boolean {
  return SOLANA_ADDRESS_REGEX.test(address);
}

// Rate limit tracking (simple in-memory for actions, real limits enforced in mutations)
const MAX_WITHDRAWAL_TOKENS = 100000;

// Helper to send transaction and poll for confirmation (avoids WebSocket issues in Node.js)
async function sendAndConfirmTransactionWithPolling(
  connection: Connection,
  transaction: Transaction,
  signers: Keypair[],
  maxRetries = 30,
  retryDelayMs = 2000
): Promise<string> {
  // Get recent blockhash
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  transaction.recentBlockhash = blockhash;
  transaction.feePayer = signers[0].publicKey;

  // Sign the transaction
  transaction.sign(...signers);

  // Send the transaction
  const signature = await connection.sendRawTransaction(transaction.serialize(), {
    skipPreflight: false,
    preflightCommitment: "confirmed",
  });

  // Poll for confirmation
  for (let i = 0; i < maxRetries; i++) {
    const status = await connection.getSignatureStatus(signature);
    
    if (status.value !== null) {
      if (status.value.err) {
        throw new Error(`Transaction failed: ${JSON.stringify(status.value.err)}`);
      }
      if (status.value.confirmationStatus === "confirmed" || status.value.confirmationStatus === "finalized") {
        return signature;
      }
    }

    // Check if blockhash is still valid
    const blockHeight = await connection.getBlockHeight();
    if (blockHeight > lastValidBlockHeight) {
      throw new Error("Transaction expired - blockhash no longer valid");
    }

    // Wait before next poll
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }

  throw new Error("Transaction confirmation timeout");
}

export const processWithdrawal = action({
  args: { withdrawalId: v.id("withdrawals") },
  handler: async (ctx, args) => {
    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const internalAny = internal as any;
    
    // Fetch withdrawal and validate
    const withdrawal = await ctx.runQuery(internalAny.withdrawals.get, {
      withdrawalId: args.withdrawalId,
    });

    if (!withdrawal) {
      console.error("Withdrawal not found:", args.withdrawalId);
      return { success: false, error: "Withdrawal not found" };
    }

    // Idempotency check - if already processed, return early
    if (withdrawal.status !== "pending") {
      console.log("Withdrawal already processed:", args.withdrawalId, withdrawal.status);
      return { 
        success: withdrawal.status === "completed", 
        status: withdrawal.status,
        signature: withdrawal.signature || undefined,
      };
    }

    // Validate destination address format
    const SOLANA_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    if (!SOLANA_ADDRESS_REGEX.test(withdrawal.destinationAddress)) {
      await ctx.runMutation(internalAny.withdrawals.markFailed, {
        withdrawalId: args.withdrawalId,
        reason: "Invalid destination address",
      });
      return { success: false, error: "Invalid destination address" };
    }

    // Validate amounts
    if (withdrawal.amountSOL <= 0) {
      await ctx.runMutation(internalAny.withdrawals.markFailed, {
        withdrawalId: args.withdrawalId,
        reason: "Invalid withdrawal amount",
      });
      return { success: false, error: "Invalid withdrawal amount" };
    }

    const secretKey = process.env.PLATFORM_PRIVATE_KEY;
    const rpcUrl =
      process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";

    if (!secretKey) {
      await ctx.runMutation(internalAny.withdrawals.markFailed, {
        withdrawalId: args.withdrawalId,
        reason: "Missing platform key",
      });
      return;
    }

    try {
      const keypair = Keypair.fromSecretKey(bs58.decode(secretKey));
      const destination = new PublicKey(withdrawal.destinationAddress);
      
      // Disable WebSocket to avoid "window is not defined" errors in Node.js
      const connection = new Connection(rpcUrl, {
        commitment: "confirmed",
        wsEndpoint: undefined,
      });

      const transaction = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: keypair.publicKey,
          toPubkey: destination,
          lamports: Math.round(withdrawal.amountSOL * LAMPORTS_PER_SOL),
        })
      );

      // Use polling-based confirmation instead of WebSocket subscriptions
      const signature = await sendAndConfirmTransactionWithPolling(
        connection,
        transaction,
        [keypair]
      );

      await ctx.runMutation(internalAny.withdrawals.markCompleted, {
        withdrawalId: args.withdrawalId,
        signature,
      });

      console.log("Withdrawal completed:", args.withdrawalId, signature);
      return { success: true, signature };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Withdrawal failed";
      console.error("Withdrawal failed:", args.withdrawalId, message);
      
      await ctx.runMutation(internalAny.withdrawals.markFailed, {
        withdrawalId: args.withdrawalId,
        reason: message,
      });
      
      return { success: false, error: message };
    }
  },
});

/**
 * Public withdrawal request action
 * Validates session, input, then creates and processes the withdrawal
 */
export const requestWithdrawal = action({
  args: {
    walletAddress: v.string(),
    amountTokens: v.number(),
    destinationAddress: v.string(),
    // Session-based authentication
    sessionId: v.string(),
  },
  handler: async (ctx, args) => {
    // Input validation
    if (!isValidSolanaAddress(args.walletAddress)) {
      throw new Error("Invalid wallet address");
    }
    if (!isValidSolanaAddress(args.destinationAddress)) {
      throw new Error("Invalid destination address");
    }
    if (args.amountTokens <= 0) {
      throw new Error("Withdrawal amount must be positive");
    }
    if (args.amountTokens > MAX_WITHDRAWAL_TOKENS) {
      throw new Error(`Maximum withdrawal is ${MAX_WITHDRAWAL_TOKENS} tokens`);
    }

    /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
    const internalAny = internal as any;

    // Validate session
    const sessionCheck = await ctx.runQuery(internalAny.sessions.validateSession, {
      sessionId: args.sessionId,
      walletAddress: args.walletAddress,
    });

    if (!sessionCheck.valid) {
      throw new Error(`Authentication failed: ${sessionCheck.error}`);
    }

    // Call the internal withdrawal mutation
    const result = await ctx.runMutation(internalAny.withdrawals.requestWithdrawal, {
      walletAddress: args.walletAddress,
      amountTokens: args.amountTokens,
      destinationAddress: args.destinationAddress,
    });

    // Automatically process the withdrawal (send SOL)
    await ctx.runAction(internalAny.withdrawalsAction.processWithdrawal, {
      withdrawalId: result.withdrawalId,
    });

    return result;
  },
});
