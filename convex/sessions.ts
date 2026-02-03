import { internalMutation, internalQuery } from "./_generated/server";
import { v } from "convex/values";

// Session validity: 24 hours
const SESSION_VALIDITY_MS = 24 * 60 * 60 * 1000;

// Internal mutation to store session
export const storeSession = internalMutation({
  args: {
    walletAddress: v.string(),
    sessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();

    // Delete any existing sessions for this wallet (one session per wallet)
    const existing = await ctx.db
      .query("sessions")
      .withIndex("by_walletAddress", (q) => q.eq("walletAddress", args.walletAddress))
      .collect();
    
    for (const session of existing) {
      await ctx.db.delete(session._id);
    }

    // Create new session
    await ctx.db.insert("sessions", {
      walletAddress: args.walletAddress,
      sessionId: args.sessionId,
      createdAt: now,
      expiresAt: now + SESSION_VALIDITY_MS,
      lastUsedAt: now,
    });
  },
});

// Internal query to validate session
export const validateSession = internalQuery({
  args: {
    sessionId: v.string(),
    walletAddress: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", args.sessionId))
      .first();

    if (!session) {
      return { valid: false, error: "Session not found" };
    }

    if (session.walletAddress !== args.walletAddress) {
      return { valid: false, error: "Session wallet mismatch" };
    }

    if (session.expiresAt < Date.now()) {
      return { valid: false, error: "Session expired" };
    }

    return { valid: true, session };
  },
});

// Internal mutation to update last used time
export const touchSession = internalMutation({
  args: {
    sessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", args.sessionId))
      .first();

    if (session) {
      await ctx.db.patch(session._id, {
        lastUsedAt: Date.now(),
      });
    }
  },
});

// Internal query to check if a session is still valid
export const checkSession = internalQuery({
  args: {
    sessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", args.sessionId))
      .first();

    if (!session) {
      return { valid: false };
    }

    if (session.expiresAt < Date.now()) {
      return { valid: false };
    }

    return { 
      valid: true, 
      walletAddress: session.walletAddress,
      expiresAt: session.expiresAt,
    };
  },
});
