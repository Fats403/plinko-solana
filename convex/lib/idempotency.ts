// Idempotency helpers for preventing duplicate operations
import { MutationCtx } from "../_generated/server";

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface IdempotencyResult<T> {
  isNew: boolean;
  result?: T;
}

/**
 * Check if an operation with this key has already been processed.
 * Returns the cached result if it exists and hasn't expired.
 */
export async function checkIdempotencyKey<T>(
  ctx: MutationCtx,
  key: string
): Promise<IdempotencyResult<T>> {
  const existing = await ctx.db
    .query("idempotencyKeys")
    .withIndex("by_key", (q) => q.eq("key", key))
    .first();

  if (existing) {
    // Check if expired
    if (existing.expiresAt < Date.now()) {
      // Expired, delete and treat as new
      await ctx.db.delete(existing._id);
      return { isNew: true };
    }
    // Return cached result
    return {
      isNew: false,
      result: existing.result ? JSON.parse(existing.result) : undefined,
    };
  }

  return { isNew: true };
}

/**
 * Store the result of an idempotent operation.
 */
export async function storeIdempotencyKey<T>(
  ctx: MutationCtx,
  key: string,
  result?: T
): Promise<void> {
  const now = Date.now();
  await ctx.db.insert("idempotencyKeys", {
    key,
    result: result !== undefined ? JSON.stringify(result) : undefined,
    createdAt: now,
    expiresAt: now + IDEMPOTENCY_TTL_MS,
  });
}

/**
 * Generate an idempotency key for game plays.
 * Uses wallet + client seed + nonce to uniquely identify a game request.
 */
export function gameIdempotencyKey(
  walletAddress: string,
  clientSeed: string,
  nonce: number
): string {
  return `game:${walletAddress}:${clientSeed}:${nonce}`;
}

/**
 * Generate an idempotency key for withdrawals.
 * Uses withdrawal ID to prevent duplicate processing.
 */
export function withdrawalIdempotencyKey(withdrawalId: string): string {
  return `withdrawal:${withdrawalId}`;
}

/**
 * Generate an idempotency key for deposits.
 * Uses transaction signature to prevent double-crediting.
 */
export function depositIdempotencyKey(signature: string): string {
  return `deposit:${signature}`;
}
