/**
 * Pending Images — Async image generation jobs for menu dish photos.
 * The Viktor image-generation cron processes these and stores imageUrl when done.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { applyRefundKeys } from "./aiAccess";
import { DISH_IMAGE_PLACEHOLDER } from "./geminiImage";

// Create pending image generation jobs for a session (called by fetchAndStoreMenuImages)
export const createPendingBatch = internalMutation({
  args: {
    sessionId: v.string(),
    jobs: v.array(
      v.object({
        index: v.number(),
        dishName: v.string(),
        imagePrompt: v.string(),
      }),
    ),
    quotaKeys: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { sessionId, jobs, quotaKeys }) => {
    const now = Date.now();
    for (const job of jobs) {
      await ctx.db.insert("pendingImages", {
        sessionId,
        index: job.index,
        dishName: job.dishName,
        imagePrompt: job.imagePrompt,
        status: "pending",
        createdAt: now,
        ...(quotaKeys && quotaKeys.length > 0 ? { quotaKeys } : {}),
      });
    }
  },
});

// Get all images for a session (for frontend subscription)
export const getSessionImages = query({
  args: { sessionId: v.string() },
  returns: v.array(
    v.object({
      _id: v.id("pendingImages"),
      index: v.number(),
      status: v.string(),
      imageUrl: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { sessionId }) => {
    const records = await ctx.db
      .query("pendingImages")
      .withIndex("by_session", q => q.eq("sessionId", sessionId))
      .collect();
    return records.map(r => ({
      _id: r._id,
      index: r.index,
      status: r.status,
      imageUrl: r.imageUrl,
    }));
  },
});

// Get pending jobs (for cron) — no returns validator to avoid _creationTime mismatch
export const getPendingJobs = internalQuery({
  args: {},
  handler: async ctx => {
    const records = await ctx.db
      .query("pendingImages")
      .withIndex("by_status", q => q.eq("status", "pending"))
      .order("asc")
      .take(10);
    // Map to plain objects for the cron script
    return records.map(r => ({
      _id: r._id,
      sessionId: r.sessionId,
      index: r.index,
      dishName: r.dishName,
      imagePrompt: r.imagePrompt,
      status: r.status,
      createdAt: r.createdAt,
    }));
  },
});

// Update image job result (called by cron after generation)
export const updateImageJob = internalMutation({
  args: {
    id: v.id("pendingImages"),
    status: v.string(),
    imageUrl: v.optional(v.string()),
    providerFailure: v.optional(v.boolean()),
  },
  handler: async (ctx, { id, status, imageUrl, providerFailure }) => {
    const update: {
      status: string;
      imageUrl?: string;
      providerFailure?: boolean;
    } = { status };
    if (imageUrl !== undefined) update.imageUrl = imageUrl;
    if (providerFailure !== undefined) update.providerFailure = providerFailure;
    await ctx.db.patch(id, update);
  },
});

/**
 * Once every charged job in the session has finished: if none produced a real
 * photo and at least one failed because of the provider, give the imageBatches
 * charge back. A stored photo keeps the charge. Keys are cleared either way
 * so a later pass cannot refund twice.
 */
export const settleImageBatchQuota = internalMutation({
  args: { sessionId: v.string() },
  returns: v.object({ refunded: v.boolean() }),
  handler: async (ctx, { sessionId }) => {
    const jobs = await ctx.db
      .query("pendingImages")
      .withIndex("by_session", q => q.eq("sessionId", sessionId))
      .collect();
    const charged = jobs.filter(job => (job.quotaKeys?.length ?? 0) > 0);
    if (charged.length === 0) return { refunded: false };

    const groups = new Map<string, typeof charged>();
    for (const job of charged) {
      const id = (job.quotaKeys ?? []).join("\n");
      const list = groups.get(id) ?? [];
      list.push(job);
      groups.set(id, list);
    }

    let refunded = false;
    for (const group of groups.values()) {
      if (
        group.some(
          job => job.status === "pending" || job.status === "processing",
        )
      ) {
        continue;
      }
      const keys = group[0]?.quotaKeys ?? [];
      const useful = group.some(
        job =>
          !!job.imageUrl &&
          job.imageUrl !== DISH_IMAGE_PLACEHOLDER &&
          job.providerFailure !== true,
      );
      const providerFailed = group.some(job => job.providerFailure === true);
      if (
        !useful &&
        providerFailed &&
        (await applyRefundKeys(ctx, keys, "imageBatches"))
      ) {
        refunded = true;
      }
      for (const job of group) {
        await ctx.db.patch(job._id, { quotaKeys: [] });
      }
    }
    if (refunded) console.log("[quota] refunded kind=imageBatches");
    return { refunded };
  },
});

// Clean up old completed/errored jobs (older than 1 hour)
export const cleanupOldJobs = internalMutation({
  args: {},
  handler: async ctx => {
    const oneHourAgo = Date.now() - 60 * 60 * 1000;
    const old = await ctx.db
      .query("pendingImages")
      .withIndex("by_status", q => q.eq("status", "done"))
      .collect();
    for (const job of old) {
      if (job.createdAt < oneHourAgo) {
        await ctx.db.delete(job._id);
      }
    }
  },
});

// Create "done" records for dishes served from the global cache
export const createCachedBatch = internalMutation({
  args: {
    sessionId: v.string(),
    jobs: v.array(
      v.object({
        index: v.number(),
        dishName: v.string(),
        imagePrompt: v.string(),
        cachedUrl: v.string(),
      }),
    ),
  },
  handler: async (ctx, { sessionId, jobs }) => {
    const now = Date.now();
    for (const job of jobs) {
      await ctx.db.insert("pendingImages", {
        sessionId,
        index: job.index,
        dishName: job.dishName,
        imagePrompt: job.imagePrompt,
        status: "done",
        imageUrl: job.cachedUrl,
        createdAt: now,
      });
    }
  },
});
