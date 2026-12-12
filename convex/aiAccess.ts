/**
 * Server-side gate for model and upload calls.
 * Logged-in users are keyed by their Convex user id.
 * Anonymous callers must present a session issued by POST /ai/session,
 * which is bound to a browser id and, when the proxy sends it, the client IP.
 */
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery } from "./_generated/server";
import {
  isAnonId,
  isOverLimit,
  type LimitProfile,
  QUOTA_ERROR,
  refundedUsage,
  SESSION_TTL_MS,
  todayUtc,
  USAGE_LIMITS,
  type UsageCounts,
  type UsageKind,
  ZERO_USAGE,
} from "./quotaPolicy";

const usageKind = v.union(
  v.literal("suggestions"),
  v.literal("suggestionAttempts"),
  v.literal("vision"),
  v.literal("uploads"),
  v.literal("imageBatches"),
  v.literal("searches"),
);

function emptyUsage(): UsageCounts {
  return { ...ZERO_USAGE };
}

async function readUsage(
  ctx: QueryCtx | MutationCtx,
  subjectKey: string,
  date: string,
): Promise<UsageCounts> {
  const row = await ctx.db
    .query("aiUsage")
    .withIndex("by_subject_date", q =>
      q.eq("subjectKey", subjectKey).eq("date", date),
    )
    .unique();
  if (!row) return emptyUsage();
  return {
    suggestions: row.suggestions,
    suggestionAttempts: row.suggestionAttempts,
    vision: row.vision,
    uploads: row.uploads,
    imageBatches: row.imageBatches,
    searches: row.searches,
  };
}

async function writeUsage(
  ctx: MutationCtx,
  subjectKey: string,
  date: string,
  counts: UsageCounts,
): Promise<void> {
  const row = await ctx.db
    .query("aiUsage")
    .withIndex("by_subject_date", q =>
      q.eq("subjectKey", subjectKey).eq("date", date),
    )
    .unique();
  if (row) {
    await ctx.db.patch(row._id, counts);
    return;
  }
  await ctx.db.insert("aiUsage", { subjectKey, date, ...counts });
}

function assertRoom(
  counts: UsageCounts,
  profile: LimitProfile,
  kind: UsageKind,
): void {
  const limit = USAGE_LIMITS[profile][kind];
  if (isOverLimit(counts[kind], limit)) {
    throw new Error(QUOTA_ERROR);
  }
}

async function planForUser(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
): Promise<"free" | "pro"> {
  const sub = await ctx.db
    .query("subscriptions")
    .withIndex("by_user", q => q.eq("userId", userId))
    .unique();
  if (sub?.plan === "pro" && sub.status === "active") return "pro";
  return "free";
}

async function bumpDailyUsage(
  ctx: MutationCtx,
  userId: Id<"users">,
  date: string,
): Promise<void> {
  const existing = await ctx.db
    .query("dailyUsage")
    .withIndex("by_user_date", q => q.eq("userId", userId).eq("date", date))
    .unique();
  if (existing) {
    await ctx.db.patch(existing._id, {
      suggestionsCount: existing.suggestionsCount + 1,
    });
    return;
  }
  await ctx.db.insert("dailyUsage", {
    userId,
    date,
    suggestionsCount: 1,
    createdAt: Date.now(),
  });
}

export async function resolveSubject(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users"> | null,
  anonSession: string | undefined,
): Promise<string> {
  if (userId) return `user:${userId}`;
  if (!anonSession) throw new Error("Non authentifié");
  const session = await ctx.db
    .query("aiSessions")
    .withIndex("by_token", q => q.eq("token", anonSession))
    .unique();
  if (!session || session.expiresAt < Date.now()) {
    throw new Error("Session expirée");
  }
  return `anon:${session.anonId}`;
}

export const openAnonymousSession = internalMutation({
  args: {
    anonId: v.string(),
    ipHash: v.union(v.string(), v.null()),
  },
  returns: v.object({
    token: v.string(),
    expiresAt: v.number(),
  }),
  handler: async (ctx, { anonId, ipHash }) => {
    if (!isAnonId(anonId)) {
      throw new Error("400 Identifiant anonyme invalide");
    }
    const date = todayUtc();
    const anonUsage = await readUsage(ctx, `anon:${anonId}`, date);
    assertRoom(anonUsage, "anon", "suggestions");
    assertRoom(anonUsage, "anon", "suggestionAttempts");
    if (ipHash) {
      const ipUsage = await readUsage(ctx, `ip:${ipHash}`, date);
      assertRoom(ipUsage, "ip", "suggestions");
      assertRoom(ipUsage, "ip", "suggestionAttempts");
    }

    const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(
      /-/g,
      "",
    );
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;
    await ctx.db.insert("aiSessions", {
      token,
      anonId,
      ipHash: ipHash ?? undefined,
      expiresAt,
      createdAt: now,
    });
    return { token, expiresAt };
  },
});

export async function applyConsume(
  ctx: MutationCtx,
  args: {
    userId: Id<"users"> | null;
    anonSession?: string;
    kind: UsageKind;
  },
): Promise<{ subjectKey: string; quotaKeys: string[] }> {
  const { userId, anonSession, kind } = args;
  const date = todayUtc();

  if (userId) {
    const profile = await planForUser(ctx, userId);
    const subjectKey = `user:${userId}`;
    const counts = await readUsage(ctx, subjectKey, date);
    if (kind === "suggestionAttempts") {
      assertRoom(counts, profile, "suggestions");
      assertRoom(counts, profile, "suggestionAttempts");
    } else {
      assertRoom(counts, profile, kind);
    }
    counts[kind] += 1;
    await writeUsage(ctx, subjectKey, date, counts);
    if (kind === "suggestions") {
      await bumpDailyUsage(ctx, userId, date);
    }
    return { subjectKey, quotaKeys: [subjectKey] };
  }

  if (!anonSession) {
    throw new Error("Non authentifié");
  }
  const session = await ctx.db
    .query("aiSessions")
    .withIndex("by_token", q => q.eq("token", anonSession))
    .unique();
  if (!session || session.expiresAt < Date.now()) {
    throw new Error("Session expirée");
  }

  const subjectKey = `anon:${session.anonId}`;
  const counts = await readUsage(ctx, subjectKey, date);
  if (kind === "suggestionAttempts") {
    assertRoom(counts, "anon", "suggestions");
    assertRoom(counts, "anon", "suggestionAttempts");
  } else {
    assertRoom(counts, "anon", kind);
  }

  let ipCounts: UsageCounts | null = null;
  const ipKey = session.ipHash ? `ip:${session.ipHash}` : null;
  if (ipKey) {
    ipCounts = await readUsage(ctx, ipKey, date);
    if (kind === "suggestionAttempts") {
      assertRoom(ipCounts, "ip", "suggestions");
      assertRoom(ipCounts, "ip", "suggestionAttempts");
    } else {
      assertRoom(ipCounts, "ip", kind);
    }
  }

  const quotaKeys = ipKey ? [subjectKey, ipKey] : [subjectKey];
  counts[kind] += 1;
  await writeUsage(ctx, subjectKey, date, counts);
  if (ipKey && ipCounts) {
    ipCounts[kind] += 1;
    await writeUsage(ctx, ipKey, date, ipCounts);
  }
  return { subjectKey, quotaKeys };
}

const QUOTA_KEY_PREFIX = /^(user:|anon:|ip:)/;

/**
 * Gives back one pre-charged counter (attempt, vision, image batch, …).
 * Refuses `suggestions`: a menu that was actually returned must stay counted,
 * and this function is the only refund path.
 * The first key is the caller's own counter. If that one is already zero,
 * nothing else is touched — a second refund cannot eat another visitor's IP tally.
 */
export async function applyRefundKeys(
  ctx: MutationCtx,
  quotaKeys: string[],
  kind: UsageKind,
): Promise<boolean> {
  if (kind === "suggestions") return false;
  const safe = quotaKeys.filter(key => QUOTA_KEY_PREFIX.test(key));
  if (safe.length === 0) return false;
  const date = todayUtc();
  let refundedSubject = false;
  for (let index = 0; index < safe.length; index++) {
    const key = safe[index]!;
    const counts = await readUsage(ctx, key, date);
    const next = refundedUsage(counts, kind);
    if (!next) {
      if (index === 0) return false;
      continue;
    }
    await writeUsage(ctx, key, date, next);
    if (index === 0) refundedSubject = true;
  }
  return refundedSubject;
}

async function chargedQuotaKeys(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users"> | null,
  anonSession: string | undefined,
): Promise<string[]> {
  if (userId) return [`user:${userId}`];
  if (!anonSession) throw new Error("Non authentifié");
  const session = await ctx.db
    .query("aiSessions")
    .withIndex("by_token", q => q.eq("token", anonSession))
    .unique();
  if (!session || session.expiresAt < Date.now()) {
    throw new Error("Session expirée");
  }
  const keys = [`anon:${session.anonId}`];
  if (session.ipHash) keys.push(`ip:${session.ipHash}`);
  return keys;
}

export async function applyRefund(
  ctx: MutationCtx,
  args: {
    userId: Id<"users"> | null;
    anonSession?: string;
    kind: UsageKind;
  },
): Promise<boolean> {
  const keys = await chargedQuotaKeys(ctx, args.userId, args.anonSession);
  return applyRefundKeys(ctx, keys, args.kind);
}

export const consume = internalMutation({
  args: {
    userId: v.union(v.id("users"), v.null()),
    anonSession: v.optional(v.string()),
    kind: usageKind,
  },
  returns: v.object({
    subjectKey: v.string(),
    quotaKeys: v.array(v.string()),
  }),
  handler: async (ctx, args) => applyConsume(ctx, args),
});

/** Internal only. Public clients have no refund mutation. */
export const refund = internalMutation({
  args: {
    userId: v.union(v.id("users"), v.null()),
    anonSession: v.optional(v.string()),
    kind: usageKind,
  },
  returns: v.object({ refunded: v.boolean() }),
  handler: async (ctx, args) => {
    const refunded = await applyRefund(ctx, args);
    if (refunded) console.log(`[quota] refunded kind=${args.kind}`);
    return { refunded };
  },
});

export const assertCaller = internalQuery({
  args: {
    userId: v.union(v.id("users"), v.null()),
    anonSession: v.optional(v.string()),
  },
  returns: v.object({ subjectKey: v.string() }),
  handler: async (ctx, { userId, anonSession }) => {
    if (userId) return { subjectKey: `user:${userId}` };
    if (!anonSession) throw new Error("Non authentifié");
    const session = await ctx.db
      .query("aiSessions")
      .withIndex("by_token", q => q.eq("token", anonSession))
      .unique();
    if (!session || session.expiresAt < Date.now()) {
      throw new Error("Session expirée");
    }
    return { subjectKey: `anon:${session.anonId}` };
  },
});
