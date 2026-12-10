import { httpAction } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

/** Serves a generated dish photo from Convex storage. The URL does not expire. */
export const dishImage = httpAction(async (ctx, req) => {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return new Response("Not found", { status: 404 });
  const blob = await ctx.storage.get(id as Id<"_storage">);
  if (!blob) return new Response("Not found", { status: 404 });
  return new Response(blob, {
    status: 200,
    headers: {
      "Content-Type": blob.type || "image/jpeg",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
});
