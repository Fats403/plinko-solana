// Rate limiting helpers for Convex functions
import { MutationCtx, QueryCtx } from "../_generated/server";

// Rate limit configurations
export const RATE_LIMITS = {
  // Games: 120 plays per minute per wallet (allows fast spam clicking)
  game: { maxRequests: 120, windowMs: 60 * 1000 },
  // Withdrawals: 5 per hour per wallet
  withdrawal: { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  // Deposits: 10 per hour per wallet
  deposit: { maxRequests: 10, windowMs: 60 * 60 * 1000 },
} as const;

type RateLimitAction = keyof typeof RATE_LIMITS;

function getRateLimitKey(action: RateLimitAction, walletAddress: string, windowStart: number): string {
  return `${action}:${walletAddress}:${windowStart}`;
}

function getWindowStart(windowMs: number): number {
  const now = Date.now();
  return Math.floor(now / windowMs) * windowMs;
}

/**
 * Check if rate limit has been exceeded (read-only check)
 */
export async function isRateLimited(
  ctx: QueryCtx,
  action: RateLimitAction,
  walletAddress: string
): Promise<boolean> {
  const config = RATE_LIMITS[action];
  const windowStart = getWindowStart(config.windowMs);
  const key = getRateLimitKey(action, walletAddress, windowStart);

  const record = await ctx.db
    .query("rateLimits")
    .withIndex("by_key", (q) => q.eq("key", key))
    .first();

  if (!record) {
    return false;
  }

  return record.count >= config.maxRequests;
}

/**
 * Check rate limit and increment counter if not exceeded
 * Returns true if rate limited (request should be rejected)
 */
export async function checkAndIncrementRateLimit(
  ctx: MutationCtx,
  action: RateLimitAction,
  walletAddress: string
): Promise<{ isLimited: boolean; remaining: number; resetAt: number }> {
  const config = RATE_LIMITS[action];
  const windowStart = getWindowStart(config.windowMs);
  const key = getRateLimitKey(action, walletAddress, windowStart);
  const resetAt = windowStart + config.windowMs;

  const record = await ctx.db
    .query("rateLimits")
    .withIndex("by_key", (q) => q.eq("key", key))
    .first();

  if (!record) {
    // First request in this window
    await ctx.db.insert("rateLimits", {
      key,
      count: 1,
      windowStart,
      expiresAt: resetAt,
    });
    return { 
      isLimited: false, 
      remaining: config.maxRequests - 1,
      resetAt,
    };
  }

  if (record.count >= config.maxRequests) {
    // Rate limited
    return { 
      isLimited: true, 
      remaining: 0,
      resetAt,
    };
  }

  // Increment counter
  await ctx.db.patch(record._id, {
    count: record.count + 1,
  });

  return { 
    isLimited: false, 
    remaining: config.maxRequests - record.count - 1,
    resetAt,
  };
}

/**
 * Throw an error if rate limited
 */
export async function enforceRateLimit(
  ctx: MutationCtx,
  action: RateLimitAction,
  walletAddress: string
): Promise<void> {
  const result = await checkAndIncrementRateLimit(ctx, action, walletAddress);
  
  if (result.isLimited) {
    const resetInSeconds = Math.ceil((result.resetAt - Date.now()) / 1000);
    throw new Error(`Rate limited. Please try again in ${resetInSeconds} seconds.`);
  }
}
