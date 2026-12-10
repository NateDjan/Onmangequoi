/**
 * Pure quota and input rules shared by Convex actions and unit tests.
 * Authenticated free plan: 3 suggestions / day (pricing page + FREE_DAILY_LIMIT).
 * Anonymous: 1 suggestion / day, plus a per-IP backstop so a rotated browser id
 * cannot call the models without bound. Pro is not metered as a product, but a
 * high safety ceiling stops a leaked session from looping the providers.
 */

export const QUOTA_ERROR = "429 quota exceeded";

export type UsageKind =
  | "suggestions"
  | "suggestionAttempts"
  | "vision"
  | "uploads"
  | "imageBatches"
  | "searches";

export type UsageCounts = Record<UsageKind, number>;

export type LimitProfile = "anon" | "free" | "pro" | "ip";

export const ZERO_USAGE: UsageCounts = {
  suggestions: 0,
  suggestionAttempts: 0,
  vision: 0,
  uploads: 0,
  imageBatches: 0,
  searches: 0,
};

export const USAGE_LIMITS: Record<LimitProfile, UsageCounts> = {
  anon: {
    suggestions: 1,
    suggestionAttempts: 3,
    vision: 4,
    uploads: 8,
    imageBatches: 3,
    searches: 2,
  },
  free: {
    suggestions: 3,
    suggestionAttempts: 9,
    vision: 12,
    uploads: 24,
    imageBatches: 9,
    searches: 6,
  },
  // Safety ceiling, not the marketed plan. A person cannot hit this in normal use.
  pro: {
    suggestions: 500,
    suggestionAttempts: 500,
    vision: 500,
    uploads: 500,
    imageBatches: 200,
    searches: 200,
  },
  ip: {
    suggestions: 30,
    suggestionAttempts: 60,
    vision: 80,
    uploads: 160,
    imageBatches: 40,
    searches: 40,
  },
};

export const MAX_INGREDIENTS_CHARS = 8_000;
export const MAX_PREFERENCES_CHARS = 1_000;
export const MAX_SEARCH_CHARS = 1_000;
export const MAX_LIST_ITEM_CHARS = 40;
export const MAX_RECIPE_TYPES = 4;
export const MAX_DIETARY = 12;
export const MAX_IMAGE_PROMPTS = 21;
export const MAX_IMAGE_PROMPT_CHARS = 4_000;
export const MAX_DISH_NAME_CHARS = 200;
export const MAX_STORAGE_ID_CHARS = 128;
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
export const STRIPE_TIMESTAMP_TOLERANCE_SEC = 5 * 60;

const ANON_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_ORIGINS = new Set([
  "https://onmangequoi.net",
  "https://www.onmangequoi.net",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
]);

const PLAN_MODES = new Set(["single", "evening", "noon_eve", "full"]);

export function todayUtc(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function isOverLimit(used: number, limit: number): boolean {
  return used >= limit;
}

export function isAnonId(value: string): boolean {
  return ANON_ID_RE.test(value);
}

export function isAllowedAiOrigin(origin: string): boolean {
  return ALLOWED_ORIGINS.has(origin);
}

export function isConvexStorageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname.endsWith(".convex.cloud") ||
        parsed.hostname.endsWith(".convex.site")) &&
      parsed.pathname.startsWith("/api/storage/")
    );
  } catch {
    return false;
  }
}

export function assertBoundedText(
  value: string,
  max: number,
  label: string,
): void {
  if (value.length > max) {
    throw new Error(`400 ${label} trop long (max ${max})`);
  }
}

export function assertSuggestInput(args: {
  ingredients: string;
  preferences?: string;
  planMode?: string;
  recipeTypes?: string[];
  dietaryConstraints?: string[];
  servings?: number;
}): void {
  assertBoundedText(args.ingredients, MAX_INGREDIENTS_CHARS, "Ingrédients");
  if (args.preferences) {
    assertBoundedText(args.preferences, MAX_PREFERENCES_CHARS, "Préférences");
  }
  if (args.planMode && !PLAN_MODES.has(args.planMode)) {
    throw new Error("400 Mode de planning invalide");
  }
  if (args.recipeTypes) {
    if (args.recipeTypes.length > MAX_RECIPE_TYPES) {
      throw new Error("400 Trop de types de recettes");
    }
    for (const item of args.recipeTypes) {
      assertBoundedText(item, MAX_LIST_ITEM_CHARS, "Type de recette");
    }
  }
  if (args.dietaryConstraints) {
    if (args.dietaryConstraints.length > MAX_DIETARY) {
      throw new Error("400 Trop de contraintes alimentaires");
    }
    for (const item of args.dietaryConstraints) {
      assertBoundedText(item, MAX_LIST_ITEM_CHARS, "Contrainte");
    }
  }
  if (
    args.servings !== undefined &&
    (args.servings < 1 || args.servings > 20)
  ) {
    throw new Error("400 Nombre de personnes invalide");
  }
}

export function assertImageBatch(prompts: string[], names: string[]): void {
  if (prompts.length > MAX_IMAGE_PROMPTS || names.length > MAX_IMAGE_PROMPTS) {
    throw new Error("400 Trop d'images demandées");
  }
  for (const prompt of prompts) {
    assertBoundedText(prompt, MAX_IMAGE_PROMPT_CHARS, "Prompt image");
  }
  for (const name of names) {
    assertBoundedText(name, MAX_DISH_NAME_CHARS, "Nom de plat");
  }
}

/** Unused by the app. Social image scripts still read FAL_KEY themselves. */
export function requireFalKey(env: { FAL_KEY?: string }): string {
  const key = env.FAL_KEY?.trim() ?? "";
  if (!key) {
    throw new Error(
      "FAL_KEY manquant : définis la variable d'environnement Convex FAL_KEY.",
    );
  }
  return key;
}
