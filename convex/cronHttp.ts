/**
 * Secret-gated HTTP entry points for jobs that used to call public mutations
 * (daily hero image, SEO recipe publish). The mutations themselves are internal.
 */

import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { timingSafeEqualHex } from "./stripeSignature";

declare const process: { env: Record<string, string | undefined> };

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function cronAuthorized(
  req: Request,
): Promise<"ok" | "missing" | "denied"> {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (!secret) return "missing";
  const header = req.headers.get("authorization") ?? "";
  const expected = await sha256Hex(`Bearer ${secret}`);
  const actual = await sha256Hex(header);
  return timingSafeEqualHex(expected, actual) ? "ok" : "denied";
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const cronHeroImage = httpAction(async (ctx, req) => {
  const auth = await cronAuthorized(req);
  if (auth === "missing") return json({ error: "CRON_SECRET manquant" }, 500);
  if (auth === "denied") return json({ error: "Non autorisé" }, 401);

  const body = (await req.json()) as Record<string, unknown>;
  const imageUrl = body.imageUrl;
  const imagePrompt = body.imagePrompt;
  const pillar = body.pillar;
  const dishName = body.dishName;
  const date = body.date;
  if (
    typeof imageUrl !== "string" ||
    typeof imagePrompt !== "string" ||
    typeof pillar !== "string" ||
    typeof dishName !== "string" ||
    typeof date !== "string"
  ) {
    return json({ error: "Arguments invalides" }, 400);
  }

  const id = await ctx.runMutation(internal.heroImage.upsert, {
    imageUrl,
    imagePrompt,
    pillar,
    dishName,
    date,
  });
  return json({ id }, 200);
});

export const cronPublishRecipe = httpAction(async (ctx, req) => {
  const auth = await cronAuthorized(req);
  if (auth === "missing") return json({ error: "CRON_SECRET manquant" }, 500);
  if (auth === "denied") return json({ error: "Non autorisé" }, 401);

  const body = (await req.json()) as Record<string, unknown>;
  const required = [
    "name",
    "description",
    "cookingTime",
    "difficulty",
    "servings",
  ] as const;
  for (const key of required) {
    if (typeof body[key] !== "string" || !body[key]) {
      return json({ error: `Argument invalide: ${key}` }, 400);
    }
  }
  if (!Array.isArray(body.ingredients) || !Array.isArray(body.steps)) {
    return json({ error: "Ingrédients ou étapes invalides" }, 400);
  }

  const result = await ctx.runMutation(internal.publicRecipes.publish, {
    name: body.name as string,
    description: body.description as string,
    cookingTime: body.cookingTime as string,
    difficulty: body.difficulty as string,
    servings: body.servings as string,
    ingredients: (body.ingredients as unknown[]).map(String),
    steps: (body.steps as unknown[]).map(String),
    imageUrl: typeof body.imageUrl === "string" ? body.imageUrl : undefined,
    recipeType:
      typeof body.recipeType === "string" ? body.recipeType : undefined,
  });
  return json(result, 200);
});
