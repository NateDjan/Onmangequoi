/**
 * Dish Image Cache — shared across ALL users.
 * Once a dish image is generated for any user, it's reused forever.
 * This cuts image generation costs by ~95% at scale.
 */
import { v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, query } from "./_generated/server";
import {
  canonicalDishCacheKey,
  dishCacheLookupKeys,
  familyDishCacheKey,
} from "./dishCacheKey";
import { todayUtc } from "./quotaPolicy";

declare const process: { env: Record<string, string | undefined> };

function stableDishUrl(storageId: string): string | null {
  const site = process.env.CONVEX_SITE_URL?.replace(/\/$/, "");
  if (!site) return null;
  return `${site}/dish-image?id=${encodeURIComponent(storageId)}`;
}

function servedUrl(record: { imageUrl: string; storageId?: string }): string {
  if (record.storageId) {
    return stableDishUrl(record.storageId) ?? record.imageUrl;
  }
  return record.imageUrl;
}

async function findCachedRecord(ctx: QueryCtx | MutationCtx, dishName: string) {
  for (const key of dishCacheLookupKeys(dishName)) {
    const record = await ctx.db
      .query("dishImages")
      .withIndex("by_dish_name", q => q.eq("dishName", key))
      .first();
    if (record) return record;
  }
  const family = familyDishCacheKey(dishName);
  if (!family) return null;
  return await ctx.db
    .query("dishImages")
    .withIndex("by_family", q => q.eq("familyKey", family))
    .first();
}

// Look up a cached image by dish name (normalized)
export const getCachedImage = query({
  args: { dishName: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { dishName }) => {
    const record = await findCachedRecord(ctx, dishName);
    return record ? servedUrl(record) : null;
  },
});

// Batch lookup: check which dishes already have cached images
export const getCachedImagesBatch = query({
  args: { dishNames: v.array(v.string()) },
  returns: v.array(v.union(v.string(), v.null())),
  handler: async (ctx, { dishNames }) => {
    const results: (string | null)[] = [];
    for (const name of dishNames) {
      const record = await findCachedRecord(ctx, name);
      results.push(record ? servedUrl(record) : null);
    }
    return results;
  },
});

// Store a newly generated image in the cache
export const storeCachedImage = internalMutation({
  args: {
    dishName: v.string(),
    imageUrl: v.string(),
    imagePrompt: v.string(),
    storageId: v.optional(v.string()),
  },
  handler: async (ctx, { dishName, imageUrl, imagePrompt, storageId }) => {
    const normalized = canonicalDishCacheKey(dishName);
    if (!normalized) return null;
    const familyKey = familyDishCacheKey(dishName) || undefined;
    const existing = await findCachedRecord(ctx, dishName);
    if (existing) {
      await ctx.db.patch(existing._id, {
        imageUrl,
        imagePrompt,
        ...(storageId ? { storageId } : {}),
        ...(familyKey ? { familyKey } : {}),
      });
      return existing._id;
    }
    return await ctx.db.insert("dishImages", {
      dishName: normalized,
      imageUrl,
      imagePrompt,
      ...(familyKey ? { familyKey } : {}),
      ...(storageId ? { storageId } : {}),
      createdAt: Date.now(),
    });
  },
});

/** Reserve one paid image for today. Callers release the slot when Gemini does not bill one. */
export const reserveImageSlot = internalMutation({
  args: { budget: v.number() },
  returns: v.object({ allowed: v.boolean() }),
  handler: async (ctx, { budget }) => {
    if (budget <= 0) return { allowed: false };
    const date = todayUtc();
    const row = await ctx.db
      .query("geminiImageSpend")
      .withIndex("by_date", q => q.eq("date", date))
      .unique();
    const count = row?.imageCount ?? 0;
    if (count >= budget) return { allowed: false };
    if (row) {
      await ctx.db.patch(row._id, { imageCount: count + 1 });
    } else {
      await ctx.db.insert("geminiImageSpend", { date, imageCount: 1 });
    }
    return { allowed: true };
  },
});

export const releaseImageSlot = internalMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const date = todayUtc();
    const row = await ctx.db
      .query("geminiImageSpend")
      .withIndex("by_date", q => q.eq("date", date))
      .unique();
    if (!row || row.imageCount <= 0) return null;
    await ctx.db.patch(row._id, { imageCount: row.imageCount - 1 });
    return null;
  },
});

// Clear ALL cached images (used when image prompt style changes)
export const clearAll = internalMutation({
  args: {},
  handler: async ctx => {
    const records = await ctx.db.query("dishImages").collect();
    for (const record of records) {
      await ctx.db.delete(record._id);
    }
    return { deleted: records.length };
  },
});

// Count total cached images (for stats)
export const getCacheStats = query({
  args: {},
  returns: v.object({ totalCached: v.number() }),
  handler: async ctx => {
    const records = await ctx.db.query("dishImages").collect();
    return { totalCached: records.length };
  },
});
