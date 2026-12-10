import { httpAction } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { dishImageResult } from "./dishImageRoute";

/** Serves a generated dish photo from Convex storage. The URL does not expire. */
export const dishImage = httpAction(async (ctx, req) => {
  const id = new URL(req.url).searchParams.get("id");
  return await dishImageResult(id, storageId =>
    ctx.storage.get(storageId as Id<"_storage">),
  );
});
