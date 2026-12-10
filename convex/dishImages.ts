/**
 * Dish Image Cache — shared across ALL users.
 * Once a dish image is generated for any user, it's reused forever.
 * This cuts image generation costs by ~95% at scale.
 */
import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";
import { normalizeDishCacheKey } from "./dishCacheKey";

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

// Look up a cached image by dish name (normalized)
export const getCachedImage = query({
  args: { dishName: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { dishName }) => {
    const normalized = normalizeDishCacheKey(dishName);
    if (!normalized) return null;
    const record = await ctx.db
      .query("dishImages")
      .withIndex("by_dish_name", q => q.eq("dishName", normalized))
      .first();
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
      const normalized = normalizeDishCacheKey(name);
      if (!normalized) {
        results.push(null);
        continue;
      }
      const record = await ctx.db
        .query("dishImages")
        .withIndex("by_dish_name", q => q.eq("dishName", normalized))
        .first();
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
    const normalized = normalizeDishCacheKey(dishName);
    if (!normalized) return null;
    // Check if already exists (race condition safety)
    const existing = await ctx.db
      .query("dishImages")
      .withIndex("by_dish_name", q => q.eq("dishName", normalized))
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, {
        imageUrl,
        imagePrompt,
        ...(storageId ? { storageId } : {}),
      });
      return existing._id;
    }
    return await ctx.db.insert("dishImages", {
      dishName: normalized,
      imageUrl,
      imagePrompt,
      ...(storageId ? { storageId } : {}),
      createdAt: Date.now(),
    });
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
