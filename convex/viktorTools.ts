/**
 * AI-powered food/recipe features.
 * Text and vision use the Gemini API. Dish photos use Gemini image generation.
 */
import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { action, internalAction } from "./_generated/server";
import {
  DISH_IMAGE_PLACEHOLDER,
  generateGeminiImage,
  requireGeminiKey,
} from "./geminiImage";
import {
  bytesToBase64,
  callGeminiJson,
  callGeminiVision,
  type JsonSchema,
} from "./geminiText";
import { parseDailyImageBudget } from "./imageBudget";
import type { UsageKind } from "./quotaPolicy";
import {
  assertBoundedText,
  assertImageBatch,
  assertSuggestInput,
  isConvexStorageUrl,
  isProviderFailureMessage,
  isUserQuotaMessage,
  MAX_DISH_NAME_CHARS,
  MAX_IMAGE_PROMPT_CHARS,
  MAX_SEARCH_CHARS,
  MAX_STORAGE_ID_CHARS,
  PROVIDER_OUTAGE_ERROR,
  PROVIDER_OUTAGE_REFUNDED,
  QUOTA_ERROR,
} from "./quotaPolicy";

declare const process: { env: Record<string, string | undefined> };

async function gate(
  ctx: ActionCtx,
  anonSession: string | undefined,
  kind: UsageKind,
): Promise<{ subjectKey: string; quotaKeys: string[] }> {
  const userId = await getAuthUserId(ctx);
  return await ctx.runMutation(internal.aiAccess.consume, {
    userId,
    anonSession,
    kind,
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/**
 * Returns the pre-charged attempt only when the failure is the provider's.
 * Never called with a menu that was already handed back to the client.
 */
async function refundProviderAttempt(
  ctx: ActionCtx,
  anonSession: string | undefined,
  kind: UsageKind,
  error: unknown,
): Promise<boolean> {
  if (!isProviderFailureMessage(errorText(error))) return false;
  try {
    const userId = await getAuthUserId(ctx);
    const result = await ctx.runMutation(internal.aiAccess.refund, {
      userId,
      anonSession,
      kind,
    });
    return result.refunded;
  } catch (refundError) {
    console.error(
      "[quota] refund failed:",
      refundError instanceof Error ? refundError.message : refundError,
    );
    return false;
  }
}

async function failGeneration(
  ctx: ActionCtx,
  anonSession: string | undefined,
  kind: UsageKind,
  errorMessage: string,
): Promise<never> {
  if (isProviderFailureMessage(errorMessage)) {
    const refunded = await refundProviderAttempt(
      ctx,
      anonSession,
      kind,
      errorMessage,
    );
    throw new Error(
      refunded ? PROVIDER_OUTAGE_REFUNDED : PROVIDER_OUTAGE_ERROR,
    );
  }
  throw new Error(errorMessage);
}

function schemaKeysFromOutputSchema(outputSchema: {
  type?: string;
  properties?: Record<string, unknown>;
}): string[] {
  return Object.keys(outputSchema?.properties ?? {});
}

function buildStructuredPrompt(
  prompt: string,
  inputText: string,
  outputSchema: { type?: string; properties?: Record<string, unknown> },
): string {
  const keys = schemaKeysFromOutputSchema(outputSchema);
  const keyHints = keys
    .map(k => {
      const prop = (outputSchema.properties?.[k] ?? {}) as {
        type?: string;
        items?: { type?: string };
        description?: string;
      };
      const t = prop.type ?? "string";
      if (t === "array") return `${k} (array of strings)`;
      if (t === "integer" || t === "number") return `${k} (integer)`;
      return `${k} (string)`;
    })
    .join(", ");

  return `${prompt}

DONNÉES UTILISATEUR :
${inputText}

FORMAT DE RÉPONSE — OBLIGATOIRE :
- Réponds UNIQUEMENT avec un objet JSON valide (pas de markdown, pas de texte hors JSON).
- L'objet DOIT contenir EXACTEMENT ces clés : ${keyHints || "(voir le schéma fourni)"}.
- Les tableaux (ingredients, steps, extras) sont des arrays de strings.
- servings et calories sont des entiers.`;
}

/**
 * Structured recipe JSON. Prompts stay the same; the provider is Gemini.
 */
async function callStructuredAI(args: {
  prompt: string;
  input_text: string;
  output_schema: { type?: string; properties?: Record<string, unknown> };
  intelligence_level?: string;
}): Promise<{ result: Record<string, unknown> | null; error: string | null }> {
  try {
    const result = await callGeminiJson({
      prompt: buildStructuredPrompt(
        args.prompt,
        args.input_text,
        args.output_schema,
      ),
      schema: args.output_schema as JsonSchema,
      apiKey: requireGeminiKey(process.env),
    });
    return { result, error: null };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[structured-ai] gemini path failed:", msg);
    return { result: null, error: msg };
  }
}

// ──────────────────────────────────────────────
// Menu Suggestion — AI generates 3 recipe ideas
// Uses flat schema because ai_structured_output
// doesn't populate nested objects in arrays.
// ──────────────────────────────────────────────

function makeRecipeSchema(prefix: string) {
  return {
    [`${prefix}_name`]: {
      type: "string",
      description: "Nom appétissant du plat",
    },
    [`${prefix}_type`]: {
      type: "string",
      description:
        "Type de plat : exactement l'une de ces valeurs : 'peu calorique', 'classique', 'gourmande'",
    },
    [`${prefix}_description`]: {
      type: "string",
      description: "Une phrase courte et alléchante",
    },
    [`${prefix}_time`]: {
      type: "string",
      description: "Temps total de préparation et cuisson (ex: 30 min, 1h15)",
    },
    [`${prefix}_difficulty`]: {
      type: "string",
      description: "Facile, Moyen ou Difficile",
    },
    [`${prefix}_servings`]: {
      type: "integer",
      description: "Nombre de portions",
    },
    [`${prefix}_ingredients`]: {
      type: "array",
      items: { type: "string" },
      description: "Liste des ingrédients avec quantités",
    },
    [`${prefix}_steps`]: {
      type: "array",
      items: { type: "string" },
      description: "Étapes de préparation",
    },
    [`${prefix}_extras`]: {
      type: "array",
      items: { type: "string" },
      description:
        "1-2 ingrédients supplémentaires optionnels qui amélioreraient le plat (ex: 'Parmesan pour garnir', 'Citron pour le jus'). Vide si le plat est déjà complet.",
    },
    [`${prefix}_calories`]: {
      type: "integer",
      description:
        "Estimation des calories par portion (kcal). Donne un chiffre réaliste basé sur les ingrédients.",
    },
  };
}

// Enforce plate style, camera angle AND ingredient fidelity on every imagePrompt
const PLATE_STYLE_SUFFIX =
  ", served on a large wide-rimmed white porcelain deep plate (assiette creuse à large rebord), entire plate fully visible in frame, wide shot showing the whole dish, camera pulled back far enough to see the complete plate with generous empty space around it, 45-degree elevated angle, fine dining presentation, never extreme close-up, never cropped plate, never small bowl or tiny plate";

/** Normalize/clean ingredient tokens for prompt injection */
function cleanIngredientLabel(raw: string): string {
  return raw
    .replace(/^\s*[-•*]+\s*/, "")
    .replace(
      /^\d+[.,]?\d*\s*(g|kg|ml|cl|l|mg|c\.?à\.?[sc]\.?|cs|cc|tasse|cups?|tbsp|tsp|oz|lb)?\s*/i,
      "",
    )
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Detect main starch / protein markers so we can forbid substitutions
 * that flux tends to invent (pasta instead of rice, noodles instead of grains, etc.).
 */
function ingredientFidelityDirectives(
  dishName: string,
  ingredients: string[],
): {
  mustShow: string[];
  forbid: string[];
} {
  const blob = `${dishName} ${ingredients.join(" ")}`.toLowerCase();
  const mustShow: string[] = [];
  const forbid: string[] = [];

  const has = (...words: string[]) => words.some(w => blob.includes(w));

  // Starches — mutually exclusive when only one is present
  const hasRice = has("riz", "rice", "risotto", "basmati", "thaï", "thai");
  const hasPasta = has(
    "pâte",
    "pate",
    "pasta",
    "spaghetti",
    "tagliatelle",
    "penne",
    "nouille",
    "noodle",
    "linguine",
    "fusilli",
    "macaroni",
  );
  const hasPotato = has("pomme de terre", "patate", "potato", "frite", "purée");
  const hasQuinoa = has("quinoa");
  const hasCouscous = has("couscous", "boulgour", "bulgur", "semoule");
  const hasBread = has("pain", "bread", "toast", "bagel");

  if (hasRice && !hasPasta) {
    mustShow.push(
      "clearly visible cooked rice grains (not pasta, not noodles)",
    );
    forbid.push(
      "pasta",
      "spaghetti",
      "noodles",
      "tagliatelle",
      "penne",
      "fusilli",
      "macaroni",
      "ramen",
      "udon",
      "vermicelli",
    );
  }
  if (hasPasta && !hasRice) {
    mustShow.push("clearly visible pasta shapes matching the recipe");
    forbid.push("rice", "risotto", "rice grains");
  }
  if (hasPotato) mustShow.push("potato pieces or fried potato as described");
  if (hasQuinoa) {
    mustShow.push("quinoa grains");
    if (!hasPasta) forbid.push("pasta", "noodles");
    if (!hasRice) forbid.push("rice");
  }
  if (hasCouscous) {
    mustShow.push("couscous / fine wheat grains");
    if (!hasPasta) forbid.push("long pasta", "spaghetti");
  }
  if (hasBread && !hasPasta && !hasRice) mustShow.push("bread as plated");

  // Proteins
  if (has("poulet", "chicken")) mustShow.push("chicken pieces");
  if (has("saumon", "salmon")) mustShow.push("salmon fillet");
  if (has("boeuf", "bœuf", "beef", "steak")) mustShow.push("beef");
  if (has("porc", "pork", "jambon", "lardon"))
    mustShow.push("pork / ham as specified");
  if (has("canard", "duck", "magret")) mustShow.push("duck / magret");
  if (has("crevette", "shrimp", "gambas")) mustShow.push("shrimp");
  if (has("thon", "tuna")) mustShow.push("tuna");
  if (has("tofu")) mustShow.push("tofu");
  if (has("œuf", "oeuf", "egg", "omelette")) mustShow.push("egg");
  if (has("feta")) mustShow.push("feta cheese cubes/crumbs");
  if (
    has(
      "fromage",
      "cheese",
      "parmesan",
      "mozza",
      "emmental",
      "chèvre",
      "chevre",
    ) &&
    !has("feta")
  ) {
    mustShow.push("cheese as specified");
  }

  // Veg frequent mismatches
  if (has("courgette", "zucchini")) mustShow.push("zucchini / courgette");
  if (has("tomate", "tomato")) mustShow.push("tomato");
  if (has("épinard", "epinard", "spinach")) mustShow.push("spinach");
  if (has("brocoli", "broccoli")) mustShow.push("broccoli florets");
  if (has("menthe", "mint")) mustShow.push("fresh mint leaves");
  if (has("citron", "lemon")) mustShow.push("lemon");
  if (has("avocat", "avocado")) mustShow.push("avocado");

  // De-dupe
  return {
    mustShow: [...new Set(mustShow)],
    forbid: [...new Set(forbid)],
  };
}

/**
 * Build a strict image prompt that forces ingredient fidelity for fal/flux.
 * Always rewrites the prompt around dish name + ingredients (LLM imagePrompt is only a hint).
 */
function buildStrictFoodImagePrompt(
  dishName: string,
  ingredients: string[],
  llmHint?: string,
): string {
  const cleaned = ingredients
    .map(cleanIngredientLabel)
    .filter(s => s.length > 1)
    .slice(0, 12);
  const { mustShow, forbid } = ingredientFidelityDirectives(dishName, cleaned);
  const ingredientList =
    cleaned.length > 0
      ? cleaned.join(", ")
      : "only the ingredients implied by the dish name";

  const hint = (llmHint || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);

  const must = mustShow.length
    ? `MUST visibly include: ${mustShow.join("; ")}.`
    : "MUST visually match the named dish and listed ingredients.";
  const no = forbid.length
    ? `STRICTLY FORBIDDEN on the plate (do NOT render): ${forbid.join(", ")}.`
    : "Do not add unrelated starches or proteins not in the recipe.";

  return [
    `Professional food photography of "${dishName}".`,
    `Authentic plated meal whose REAL ingredients are exactly: ${ingredientList}.`,
    must,
    no,
    "Do not substitute the main carb or protein. If the recipe is rice-based, show RICE grains only — never pasta or noodles. If pasta-based, show pasta — never rice.",
    hint ? `Plating cue: ${hint}.` : "",
    "Photorealistic, appetizing, restaurant quality, soft natural lighting, shallow depth of field, editorial food magazine style",
    PLATE_STYLE_SUFFIX.replace(/^,\s*/, ""),
  ]
    .filter(Boolean)
    .join(" ");
}

function enforceImagePromptStyle(
  prompt: string,
  dishName?: string,
  ingredients?: string[],
): string {
  if (dishName) {
    return buildStrictFoodImagePrompt(dishName, ingredients ?? [], prompt);
  }
  const lower = prompt.toLowerCase();
  if (lower.includes("wide-rimmed") && lower.includes("entire plate"))
    return prompt;
  const stripped = prompt
    .replace(/, served on a large wide-rimmed.*$/i, "")
    .replace(/, (photographed|shot) at a 45.*$/i, "");
  return stripped + PLATE_STYLE_SUFFIX;
}

function extractRecipe(
  data: Record<string, unknown>,
  prefix: string,
  fallbackType: string,
) {
  const rawType = String(data[`${prefix}_type`] || fallbackType)
    .toLowerCase()
    .trim();
  // Normalize to one of the 3 valid types
  let type = fallbackType;
  if (
    rawType.includes("calor") ||
    rawType.includes("light") ||
    rawType.includes("léger") ||
    rawType.includes("régime")
  ) {
    type = "peu calorique";
  } else if (
    rawType.includes("sport") ||
    rawType.includes("prot") ||
    rawType.includes("énergie") ||
    rawType.includes("muscle")
  ) {
    type = "sport";
  } else if (
    rawType.includes("gourm") ||
    rawType.includes("indulg") ||
    rawType.includes("riche")
  ) {
    type = "gourmande";
  }
  const name = String(data[`${prefix}_name`] || "Plat du chef");
  const ingredients = Array.isArray(data[`${prefix}_ingredients`])
    ? (data[`${prefix}_ingredients`] as string[]).map(String)
    : [];
  const llmImagePrompt = String(data[`${prefix}_imagePrompt`] || "");
  return {
    name,
    type,
    description: String(
      data[`${prefix}_description`] || "Un délicieux plat à découvrir !",
    ),
    cookingTime: String(data[`${prefix}_time`] || "30 min"),
    difficulty: String(data[`${prefix}_difficulty`] || "Moyen"),
    servings:
      typeof data[`${prefix}_servings`] === "number"
        ? (data[`${prefix}_servings`] as number)
        : 4,
    ingredients,
    steps: Array.isArray(data[`${prefix}_steps`])
      ? (data[`${prefix}_steps`] as string[]).map(String)
      : [],
    imagePrompt: enforceImagePromptStyle(llmImagePrompt, name, ingredients),
    extras: Array.isArray(data[`${prefix}_extras`])
      ? (data[`${prefix}_extras`] as string[]).map(String)
      : [],
    calories:
      typeof data[`${prefix}_calories`] === "number"
        ? (data[`${prefix}_calories`] as number)
        : undefined,
  };
}

// Plan modes:
// "single"   → 3 recettes pour un repas (comportement original)
// "evening"  → 7 dîners (1 par soir sur la semaine)
// "noon_eve" → 7 déjeuners + 7 dîners
// "full"     → 7 petits-déj + 7 déjeuners + 7 dîners

interface Menu {
  name: string;
  type: string;
  description: string;
  cookingTime: string;
  difficulty: string;
  servings: number;
  ingredients: string[];
  steps: string[];
  imagePrompt: string;
  extras: string[];
  calories?: number;
}

function makeWeeklySchema(slots: string[]) {
  const props: Record<string, unknown> = {};
  for (const slot of slots) {
    const p = `slot_${slot}`;
    props[`${p}_name`] = {
      type: "string",
      description: "Nom appétissant du plat",
    };
    props[`${p}_description`] = {
      type: "string",
      description: "Une phrase courte",
    };
    props[`${p}_time`] = {
      type: "string",
      description: "Temps de préparation (ex: 20 min)",
    };
    props[`${p}_difficulty`] = {
      type: "string",
      description: "Facile, Moyen ou Difficile",
    };
    props[`${p}_servings`] = {
      type: "integer",
      description: "Nombre de portions",
    };
    props[`${p}_ingredients`] = {
      type: "array",
      items: { type: "string" },
      description: "Ingrédients avec quantités",
    };
    props[`${p}_steps`] = {
      type: "array",
      items: { type: "string" },
      description: "Étapes de préparation",
    };
    props[`${p}_calories`] = {
      type: "integer",
      description: "Estimation calories par portion (kcal)",
    };
  }
  return props;
}

function extractWeeklyRecipe(
  data: Record<string, unknown>,
  slot: string,
): Menu {
  const p = `slot_${slot}`;
  const name = String(data[`${p}_name`] || "Plat du chef");
  const ingredients = Array.isArray(data[`${p}_ingredients`])
    ? (data[`${p}_ingredients`] as string[]).map(String)
    : [];
  const llmImagePrompt = String(data[`${p}_imagePrompt`] || "");
  return {
    name,
    type: "classique",
    description: String(data[`${p}_description`] || ""),
    cookingTime: String(data[`${p}_time`] || "30 min"),
    difficulty: String(data[`${p}_difficulty`] || "Facile"),
    servings:
      typeof data[`${p}_servings`] === "number"
        ? (data[`${p}_servings`] as number)
        : 4,
    ingredients,
    steps: Array.isArray(data[`${p}_steps`])
      ? (data[`${p}_steps`] as string[]).map(String)
      : [],
    imagePrompt: enforceImagePromptStyle(llmImagePrompt, name, ingredients),
    extras: [],
    calories:
      typeof data[`${p}_calories`] === "number"
        ? (data[`${p}_calories`] as number)
        : undefined,
  };
}

// Recipe type definitions for user preferences
// "classique" | "allege" | "sport" | "gourmand"
// "custom" is generated when user fills "envie particulière"

const RECIPE_TYPE_PROMPTS: Record<
  string,
  { label: string; desc: string; fallback: string }
> = {
  classique: {
    label: "Classique",
    desc: "un plat familial traditionnel, bien équilibré, savoureux et accessible à tous",
    fallback: "classique",
  },
  allege: {
    label: "Allégé",
    desc: "un plat léger, peu calorique, healthy, idéal pour un régime ou surveiller sa ligne",
    fallback: "peu calorique",
  },
  sport: {
    label: "Sport",
    desc: "un plat riche en protéines, équilibré, idéal pour la récupération sportive ou faire le plein d'énergie",
    fallback: "sport",
  },
  gourmand: {
    label: "Gourmand",
    desc: "un plat riche, savoureux, décadent, un plaisir sans compromis",
    fallback: "gourmande",
  },
};

// Dietary constraint labels for prompt injection
const DIETARY_CONSTRAINT_LABELS: Record<string, string> = {
  vegetarien: "Végétarien — pas de viande ni poisson",
  vegan:
    "Végan — aucun produit animal (pas de viande, poisson, œufs, lait, beurre, fromage, miel)",
  halal: "Halal — pas de porc, pas d'alcool, viande halal uniquement",
  casher: "Casher — pas de porc, pas de crustacés, pas de mélange viande/lait",
  sans_porc:
    "Sans porc — aucun produit à base de porc (jambon, lardons, saucisse, etc.)",
  sans_gluten:
    "Sans gluten — pas de blé, orge, seigle, avoine (sauf certifié sans gluten)",
  sans_lactose:
    "Sans lactose — pas de lait, crème, beurre, fromage (sauf sans lactose)",
  sans_fruits_de_mer: "Sans fruits de mer ni crustacés",
  sans_noix: "Sans noix ni arachides — aucun fruit à coque",
  sans_oeufs: "Sans œufs",
  sans_soja: "Sans soja ni dérivés de soja",
};

export const suggestMenus = action({
  args: {
    ingredients: v.string(),
    preferences: v.optional(v.string()),
    planMode: v.optional(v.string()), // "single" | "evening" | "noon_eve" | "full"
    recipeTypes: v.optional(v.array(v.string())), // e.g. ["classique", "gourmand"]
    dietaryConstraints: v.optional(v.array(v.string())), // e.g. ["halal", "sans_gluten"]
    servings: v.optional(v.number()), // number of people
    anonSession: v.optional(v.string()),
  },
  returns: v.object({
    menus: v.array(
      v.object({
        name: v.string(),
        type: v.string(),
        description: v.string(),
        cookingTime: v.string(),
        difficulty: v.string(),
        servings: v.number(),
        ingredients: v.array(v.string()),
        steps: v.array(v.string()),
        imagePrompt: v.string(),
        extras: v.array(v.string()),
        calories: v.optional(v.number()),
        slot: v.optional(v.string()),
        chefName: v.optional(v.string()),
        chefInspired: v.optional(v.boolean()),
      }),
    ),
  }),
  handler: async (
    ctx,
    {
      ingredients,
      preferences,
      planMode = "single",
      recipeTypes,
      dietaryConstraints,
      servings,
      anonSession,
    },
  ) => {
    assertSuggestInput({
      ingredients,
      preferences,
      planMode,
      recipeTypes,
      dietaryConstraints,
      servings,
    });
    await gate(ctx, anonSession, "suggestionAttempts");
    const commitMenus = async <T extends { menus: unknown }>(
      payload: T,
    ): Promise<T> => {
      await gate(ctx, anonSession, "suggestions");
      return payload;
    };

    // Build dietary constraints prompt section
    const constraintsList = (dietaryConstraints ?? [])
      .map(c => DIETARY_CONSTRAINT_LABELS[c])
      .filter(Boolean);
    const constraintsPrompt =
      constraintsList.length > 0
        ? `\n\nCONTRAINTES ALIMENTAIRES OBLIGATOIRES (à respecter impérativement) :\n${constraintsList.map(c => `- ${c}`).join("\n")}\n- Si un ingrédient fourni par l'utilisateur contrevient à une contrainte, NE L'UTILISE PAS dans la recette.`
        : "";

    const servingsText =
      servings && servings !== 4
        ? `\nNombre de personnes : ${servings} (adapte les quantités en conséquence)`
        : "";
    const inputText = `Ingrédients disponibles : ${ingredients}${servingsText}${preferences ? `\n\nEnvies / préférences : ${preferences}` : ""}${constraintsPrompt}`;

    if (planMode === "single") {
      // ── If user has a specific request ("envie particulière"), generate ONLY that one recipe ──
      if (preferences && preferences.trim().length > 0) {
        const prompt = `Tu es un chef cuisinier. Propose UNE SEULE recette en utilisant STRICTEMENT les ingrédients fournis, en respectant l'envie spécifique de l'utilisateur.\n\nRÈGLES ABSOLUES SUR LES INGRÉDIENTS :\n- Utilise UNIQUEMENT les ingrédients listés par l'utilisateur + sel, poivre et eau (considérés toujours disponibles).\n- N'ajoute AUCUN autre ingrédient non mentionné.\n- Si la liste est limitée, adapte la recette : fais simple mais bon.\n- La recette doit coller le plus possible à l'envie exprimée.\n\nFournis pour recipe1 : name, type, description, time, difficulty, servings, ingredients, steps, extras, calories. Description : une phrase.`;

        const outputSchema = {
          type: "object" as const,
          properties: makeRecipeSchema("recipe1"),
        };

        const aiResponse = await callStructuredAI({
          prompt,
          output_schema: outputSchema,
          input_text: inputText,
          intelligence_level: "balanced",
        });

        if (aiResponse.error || !aiResponse.result) {
          throw await failGeneration(
            ctx,
            anonSession,
            "suggestionAttempts",
            aiResponse.error ?? "Impossible de générer le menu",
          );
        }

        const singleMenu: Array<
          ReturnType<typeof extractRecipe> & {
            slot: undefined;
            chefName?: string;
            chefInspired?: boolean;
          }
        > = [
          {
            ...extractRecipe(aiResponse.result, "recipe1", "classique"),
            slot: undefined,
          },
        ];

        // ── Chef recipe matching for single-recipe mode too ──
        const singleIngList = ingredients
          .split(/[,;\n]+/)
          .map((i: string) => i.trim().toLowerCase())
          .filter((i: string) => i.length > 0);

        if (singleIngList.length >= 2) {
          try {
            const singleChefMatches = await ctx.runQuery(
              api.chefRecipes.findMatches,
              {
                userIngredients: singleIngList,
                limit: 1,
              },
            );
            console.log(
              "[chef-match-single] Found matches:",
              singleChefMatches.length,
            );
            if (singleChefMatches.length > 0) {
              const chef = singleChefMatches[0];
              singleMenu.push({
                name: chef.name,
                type: "classique",
                description: chef.description,
                cookingTime: chef.cookingTime,
                difficulty: chef.difficulty,
                servings: chef.servings,
                ingredients: chef.ingredients,
                steps: chef.steps,
                imagePrompt: buildStrictFoodImagePrompt(
                  chef.name,
                  Array.isArray(chef.ingredients)
                    ? chef.ingredients.map(String)
                    : [],
                  chef.imagePrompt,
                ),
                extras: [] as string[],
                calories: chef.calories,
                slot: undefined,
                chefName: chef.chefName,
                chefInspired: true as const,
              });
            }
          } catch (_e) {
            console.error("[chef-match-single] Failed:", _e);
          }
        }

        return await commitMenus({ menus: singleMenu });
      }

      // ── Determine which recipe types to generate ──
      // Default: only "classique" if no preference saved; use saved preferences otherwise
      const typesToGenerate: string[] =
        recipeTypes && recipeTypes.length > 0 ? recipeTypes : ["classique"];

      // Build dynamic prompt for each selected type
      const recipeEntries = typesToGenerate.map((t, i) => {
        const key = `recipe${i + 1}`;
        const cfg = RECIPE_TYPE_PROMPTS[t] ?? RECIPE_TYPE_PROMPTS.classique;
        return { key, type: t, cfg };
      });

      const typeRules = recipeEntries
        .map(({ key, cfg }) => `- ${key} DOIT être : ${cfg.desc}.`)
        .join("\n");

      const recipeCount = recipeEntries.length;
      const recipeKeys = recipeEntries.map(r => r.key).join(", ");

      const prompt = `Tu es un chef cuisinier. Propose exactement ${recipeCount} recette${recipeCount > 1 ? "s" : ""} en utilisant STRICTEMENT les ingrédients fournis par l'utilisateur.\n\nRÈGLE SUR LES TYPES — OBLIGATOIRE :\n${typeRules}\n\nRÈGLES SUR LES RECETTES :\n- Propose des recettes CLASSIQUES et TRADITIONNELLES en priorité (plats familiaux du quotidien, cuisine française ou internationale bien connue). Évite les recettes trop originales ou exotiques sauf si l'utilisateur le demande.\n- Chaque recette doit avoir un nom reconnaissable (Poulet rôti, Pâtes carbonara, Salade niçoise…).\n\nRÈGLES ABSOLUES SUR LES INGRÉDIENTS :\n- Utilise UNIQUEMENT les ingrédients listés par l'utilisateur + sel, poivre et eau (considérés toujours disponibles).\n- N'ajoute AUCUN autre ingrédient non mentionné.\n- Dans "ingredients", liste UNIQUEMENT des ingrédients qui viennent de la liste fournie (+ sel/poivre/eau).\n- Si la liste est limitée, adapte les recettes : fais simple mais bon.\n\nPour chaque recette (${recipeKeys}), fournis :\n- name, type, description (une phrase), time, difficulty, servings, ingredients, steps, extras, calories`;

      const outputSchema = {
        type: "object" as const,
        properties: recipeEntries.reduce(
          (acc, { key }) => ({ ...acc, ...makeRecipeSchema(key) }),
          {} as Record<string, unknown>,
        ),
      };

      const aiResponse = await callStructuredAI({
        prompt,
        output_schema: outputSchema,
        input_text: inputText,
        intelligence_level: "balanced",
      });

      if (aiResponse.error || !aiResponse.result) {
        throw await failGeneration(
          ctx,
          anonSession,
          "suggestionAttempts",
          aiResponse.error ?? "Impossible de générer les menus",
        );
      }

      const data = aiResponse.result;
      const menus = recipeEntries.map(({ key, cfg }) => ({
        ...extractRecipe(data, key, cfg.fallback),
        slot: undefined,
      }));

      // ── Check for matching chef recipes ──────────────────────────────────
      // Parse user ingredients into a normalized list for matching
      const userIngList = ingredients
        .split(/[,;\n]+/)
        .map((i: string) => i.trim().toLowerCase())
        .filter((i: string) => i.length > 0);

      console.log(
        "[chef-match] Raw ingredients string:",
        JSON.stringify(ingredients),
      );
      console.log("[chef-match] Parsed list:", JSON.stringify(userIngList));

      if (userIngList.length >= 2) {
        try {
          const chefMatches = await ctx.runQuery(api.chefRecipes.findMatches, {
            userIngredients: userIngList,
            limit: 1,
          });

          console.log(
            "[chef-match] Found matches:",
            chefMatches.length,
            chefMatches.map((m: any) => m.name),
          );
          if (chefMatches.length > 0) {
            const chef = chefMatches[0];
            // Replace the last AI recipe with the chef recipe
            const chefMenu = {
              name: chef.name,
              type: "classique",
              description: `${chef.description}`,
              cookingTime: chef.cookingTime,
              difficulty: chef.difficulty,
              servings: chef.servings,
              ingredients: chef.ingredients,
              steps: chef.steps,
              imagePrompt: buildStrictFoodImagePrompt(
                chef.name,
                Array.isArray(chef.ingredients)
                  ? chef.ingredients.map(String)
                  : [],
                chef.imagePrompt,
              ),
              extras: [] as string[],
              calories: chef.calories,
              slot: undefined,
              chefName: chef.chefName,
              chefInspired: true as const,
            };

            if (menus.length > 1) {
              // Replace the last one
              menus[menus.length - 1] = chefMenu;
            } else {
              // Add as a second option
              menus.push(chefMenu);
            }
          }
        } catch (_e) {
          // Chef recipe matching is non-critical — don't fail the whole request
          console.error("Chef recipe matching failed:", _e);
        }
      }

      return await commitMenus({ menus });
    }

    // ── Weekly plan modes ──
    const DAYS = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"];
    const DAY_LABELS: Record<string, string> = {
      lun: "Lundi",
      mar: "Mardi",
      mer: "Mercredi",
      jeu: "Jeudi",
      ven: "Vendredi",
      sam: "Samedi",
      dim: "Dimanche",
    };

    let slots: string[] = [];
    if (planMode === "evening") {
      slots = DAYS.map(d => `${d}_soir`);
    } else if (planMode === "noon_eve") {
      slots = DAYS.flatMap(d => [`${d}_midi`, `${d}_soir`]);
    } else if (planMode === "full") {
      slots = DAYS.flatMap(d => [`${d}_matin`, `${d}_midi`, `${d}_soir`]);
    }

    const mealLabels: Record<string, string> = {
      matin: "Petit-déjeuner",
      midi: "Déjeuner",
      soir: "Dîner",
    };

    const slotDescriptions = slots
      .map(s => {
        const [day, meal] = s.split("_");
        return `${s} (${DAY_LABELS[day]} — ${mealLabels[meal]})`;
      })
      .join(", ");

    const prompt = `Tu es un chef cuisinier créatif. Tu dois planifier les repas de la semaine en utilisant STRICTEMENT les ingrédients fournis par l'utilisateur.

RÈGLES ABSOLUES SUR LES INGRÉDIENTS :
- Utilise UNIQUEMENT les ingrédients listés + sel, poivre et eau (toujours disponibles).
- N'ajoute AUCUN autre ingrédient non mentionné.
- Si la liste est limitée, adapte : fais simple mais bon et varié.
- Varie les recettes pour ne pas répéter le même plat plusieurs fois dans la semaine.

Tu dois fournir une recette pour chacun des créneaux suivants : ${slotDescriptions}.

Pour chaque créneau (ex: slot_lun_soir), fournis :
- name : nom appétissant du plat
- description : description courte (1-2 phrases)
- time : temps de préparation (ex: "20 min")
- difficulty : Facile, Moyen ou Difficile
- servings : nombre de portions (entier)
- ingredients : liste des ingrédients avec quantités
- steps : étapes de préparation claires
- calories : estimation réaliste des calories par portion (kcal)`;

    const outputSchema = {
      type: "object" as const,
      properties: makeWeeklySchema(slots),
    };

    const aiResponse = await callStructuredAI({
      prompt,
      output_schema: outputSchema,
      input_text: inputText,
      intelligence_level: "balanced",
    });

    if (aiResponse.error || !aiResponse.result) {
      throw await failGeneration(
        ctx,
        anonSession,
        "suggestionAttempts",
        aiResponse.error ?? "Impossible de générer le planning",
      );
    }

    const data = aiResponse.result;
    const menus = slots.map(slot => ({
      ...extractWeeklyRecipe(data, slot),
      slot,
    }));

    return await commitMenus({ menus });
  },
});

export const generateUploadUrl = action({
  args: { anonSession: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, { anonSession }) => {
    await gate(ctx, anonSession, "uploads");
    return await ctx.storage.generateUploadUrl();
  },
});

export const getStorageUrl = action({
  args: {
    storageId: v.string(),
    anonSession: v.optional(v.string()),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { storageId, anonSession }) => {
    if (storageId.length === 0 || storageId.length > MAX_STORAGE_ID_CHARS) {
      throw new Error("400 Identifiant de fichier invalide");
    }
    const userId = await getAuthUserId(ctx);
    await ctx.runQuery(internal.aiAccess.assertCaller, { userId, anonSession });
    return await ctx.storage.getUrl(storageId as any);
  },
});

// Legacy no-op: photo analysis is done via analyzePhotoDirectly.
// Kept so old clients calling triggerPhotoAnalysis don't crash.
export const triggerPhotoAnalysis = action({
  args: {},
  returns: v.object({ triggered: v.boolean() }),
  handler: async () => {
    return { triggered: false };
  },
});

// ──────────────────────────────────────────────────────────────────────────────
// Direct photo analysis — no cron, no polling delay (~5-8s total)
// Calls Viktor AI vision directly from Convex action
// ──────────────────────────────────────────────────────────────────────────────

interface FoodItem {
  name: string;
  confidence: string;
  category: string;
}

const FOOD_ITEM_SCHEMA: JsonSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: { type: "string" },
      confidence: { type: "string" },
      category: { type: "string" },
    },
    required: ["name", "confidence", "category"],
  },
};

async function loadInlineImage(
  imageUrl: string,
): Promise<{ base64: string; mimeType: string }> {
  const response = await fetch(imageUrl);
  if (!response.ok) {
    throw new Error(`Lecture photo impossible (${response.status})`);
  }
  const headerType =
    response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  const mimeType = headerType.startsWith("image/") ? headerType : "image/jpeg";
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { base64: bytesToBase64(bytes), mimeType };
}

async function analyzeFoodImage(imageUrl: string): Promise<FoodItem[]> {
  const prompt = `Tu es un expert en reconnaissance d'aliments et en lecture de tickets de caisse / reçus de supermarché. Analyse cette image et identifie TOUS les produits alimentaires.

L'image peut être :
A) Une photo d'aliments (frigo, placard, plan de travail, rayon de supermarché, etc.)
B) Un ticket de caisse / reçu / bon de commande de supermarché ou magasin alimentaire
C) Une capture d'écran d'une commande de courses en ligne (Carrefour, Leclerc, Auchan, Uber Eats, etc.)

RÈGLES IMPORTANTES :
- Identifie CHAQUE aliment/produit alimentaire distinct
- Pour les tickets de caisse : lis les noms des produits listés, même abrégés (ex: "TOM CERISE" → "Tomates cerises", "PV SAUMON FUM" → "Saumon fumé", "LT DEMI ECR" → "Lait demi-écrémé")
- Ignore les produits non alimentaires sur un ticket (sacs, produits ménagers, etc.)
- Utilise les noms complets en français
- Sois exhaustif : inclus légumes, fruits, viandes, produits laitiers, boissons, condiments, surgelés, etc.
- confidence: "haute" = clairement lisible/visible, "moyenne" = partiellement lisible/visible, "basse" = incertain
- category: légume / fruit / viande / poisson / produit laitier / féculent / condiment / boisson / surgelé / autre
- Si aucun aliment visible ou lisible, retourne un tableau vide []

Réponds UNIQUEMENT avec un tableau JSON valide, sans markdown, sans autre texte :
[{"name": "Tomates cerises", "confidence": "haute", "category": "légume"}, ...]`;

  const image = await loadInlineImage(imageUrl);
  const parsedJson = await callGeminiVision({
    prompt,
    imageBase64: image.base64,
    mimeType: image.mimeType,
    schema: FOOD_ITEM_SCHEMA,
    apiKey: requireGeminiKey(process.env),
    timeoutMs: 25_000,
  });
  const parsed = (Array.isArray(parsedJson) ? parsedJson : []) as Array<{
    name: string;
    confidence?: string;
    category?: string;
  }>;
  return parsed
    .filter(item => item.name && item.name.trim())
    .map(item => ({
      name: item.name.trim(),
      confidence: item.confidence ?? "haute",
      category: item.category ?? "autre",
    }));
}

export const analyzePhotoDirectly = action({
  args: {
    analysisId: v.id("photoAnalysis"),
    imageUrl: v.string(),
    anonSession: v.optional(v.string()),
  },
  returns: v.object({
    success: v.boolean(),
    itemCount: v.number(),
  }),
  handler: async (ctx, { analysisId, anonSession }) => {
    const { subjectKey } = await gate(ctx, anonSession, "vision");
    const record = await ctx.runQuery(internal.photoAnalysis.getInternal, {
      id: analysisId,
    });
    if (!record) {
      return { success: false, itemCount: 0 };
    }
    if (record.subjectKey && record.subjectKey !== subjectKey) {
      throw new Error("Non autorisé");
    }
    if (!isConvexStorageUrl(record.imageUrl)) {
      await ctx.runMutation(internal.photoAnalysis.updateAnalysis, {
        id: analysisId,
        status: "error",
        summary: "Photo invalide",
      });
      return { success: false, itemCount: 0 };
    }

    // Mark as processing
    await ctx.runMutation(internal.photoAnalysis.updateAnalysis, {
      id: analysisId,
      status: "processing",
    });

    try {
      const items = await analyzeFoodImage(record.imageUrl);

      if (items.length === 0) {
        await ctx.runMutation(internal.photoAnalysis.updateAnalysis, {
          id: analysisId,
          status: "error",
          summary:
            "Aucun ingrédient détecté dans cette photo. Réessaie avec une photo plus nette.",
        });
        return { success: false, itemCount: 0 };
      }

      const summary = `J'ai trouvé ${items.length} produit${items.length !== 1 ? "s" : ""} !`;

      await ctx.runMutation(internal.photoAnalysis.updateAnalysis, {
        id: analysisId,
        status: "done",
        items: JSON.stringify(items),
        summary,
      });

      return { success: true, itemCount: items.length };
    } catch (e) {
      console.error("analyzePhotoDirectly error:", e);
      const providerFailure = isProviderFailureMessage(errorText(e));
      const refunded = providerFailure
        ? await refundProviderAttempt(ctx, anonSession, "vision", e)
        : false;
      const summary = providerFailure
        ? refunded
          ? PROVIDER_OUTAGE_REFUNDED
          : PROVIDER_OUTAGE_ERROR
        : "L'analyse a échoué, réessaie avec une nouvelle photo";
      await ctx.runMutation(internal.photoAnalysis.updateAnalysis, {
        id: analysisId,
        status: "error",
        summary,
      });
      return { success: false, itemCount: 0 };
    }
  },
});

function isQuotaFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes(QUOTA_ERROR) || /quota/i.test(message);
}

async function storeDishImage(
  ctx: ActionCtx,
  bytes: Uint8Array,
  mimeType: string,
): Promise<{ storageId: string; imageUrl: string } | null> {
  const site = process.env.CONVEX_SITE_URL?.replace(/\/$/, "");
  if (!site) return null;
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const blob = new Blob([buffer], { type: mimeType });
  const storageId = await ctx.storage.store(blob);
  return {
    storageId,
    imageUrl: `${site}/dish-image?id=${encodeURIComponent(storageId)}`,
  };
}

export const fetchAndStoreMenuImages = action({
  args: {
    imagePrompts: v.array(v.string()),
    dishNames: v.array(v.string()),
    sessionId: v.optional(v.string()),
    anonSession: v.optional(v.string()),
  },
  returns: v.object({
    sessionId: v.string(),
    urls: v.array(v.union(v.string(), v.null())),
  }),
  handler: async (ctx, { imagePrompts, dishNames, sessionId, anonSession }) => {
    assertImageBatch(imagePrompts, dishNames);
    const userId = await getAuthUserId(ctx);
    await ctx.runQuery(internal.aiAccess.assertCaller, { userId, anonSession });
    // Generate a unique session ID for this batch
    const sid =
      sessionId ??
      Math.random().toString(36).slice(2) + Date.now().toString(36);

    // Cache lookup uses the normalized dish name (accents, stopwords, word order).
    const names = dishNames.map(name => name ?? "");
    const cachedUrls: (string | null)[] = await ctx.runQuery(
      api.dishImages.getCachedImagesBatch,
      {
        dishNames: names,
      },
    );

    // Insert immediate results from cache into pendingImages as "done"
    // and only create pending jobs for uncached dishes
    const jobsToGenerate: Array<{
      index: number;
      dishName: string;
      imagePrompt: string;
    }> = [];
    const prefilledJobs: Array<{
      index: number;
      dishName: string;
      imagePrompt: string;
      cachedUrl: string;
    }> = [];

    for (let i = 0; i < imagePrompts.length; i++) {
      if (cachedUrls[i]) {
        prefilledJobs.push({
          index: i,
          dishName: names[i],
          imagePrompt: imagePrompts[i],
          cachedUrl: cachedUrls[i] as string,
        });
      } else {
        jobsToGenerate.push({
          index: i,
          dishName: names[i],
          imagePrompt: imagePrompts[i],
        });
      }
    }

    // Create done records for cached images
    if (prefilledJobs.length > 0) {
      await ctx.runMutation(internal.pendingImages.createCachedBatch, {
        sessionId: sid,
        jobs: prefilledJobs,
      });
    }

    // Uncached dishes stay null. The client asks for one photo at a time
    // (the first card, then whichever recipe the user opens) via ensureDishImage.
    // A suggestion no longer spends 2–21 Gemini images up front.
    if (jobsToGenerate.length > 0) {
      console.log(
        `[images] ${jobsToGenerate.length} photo(s) deferred, ${prefilledJobs.length} from cache`,
      );
    }

    return { sessionId: sid, urls: cachedUrls };
  },
});

/**
 * One paid dish photo, only when the client actually needs it.
 * Cache and the daily budget are checked before any Gemini call.
 * A miss returns the placeholder; the recipe is never blocked on a photo.
 */
export const ensureDishImage = action({
  args: {
    dishName: v.string(),
    imagePrompt: v.string(),
    anonSession: v.optional(v.string()),
  },
  returns: v.object({
    imageUrl: v.string(),
    source: v.union(
      v.literal("cache"),
      v.literal("generated"),
      v.literal("placeholder"),
    ),
  }),
  handler: async (
    ctx,
    { dishName, imagePrompt, anonSession },
  ): Promise<{
    imageUrl: string;
    source: "cache" | "generated" | "placeholder";
  }> => {
    assertBoundedText(dishName, MAX_DISH_NAME_CHARS, "Nom de plat");
    assertBoundedText(imagePrompt, MAX_IMAGE_PROMPT_CHARS, "Prompt image");
    const userId = await getAuthUserId(ctx);
    await ctx.runQuery(internal.aiAccess.assertCaller, { userId, anonSession });

    const cached: string | null = await ctx.runQuery(
      api.dishImages.getCachedImage,
      { dishName },
    );
    if (cached) return { imageUrl: cached, source: "cache" as const };

    const placeholder = {
      imageUrl: DISH_IMAGE_PLACEHOLDER,
      source: "placeholder" as const,
    };
    const budget = parseDailyImageBudget(process.env.GEMINI_DAILY_IMAGE_BUDGET);
    const reserved = await ctx.runMutation(
      internal.dishImages.reserveImageSlot,
      { budget },
    );
    if (!reserved.allowed) return placeholder;

    try {
      await gate(ctx, anonSession, "imageBatches");
    } catch (error) {
      await ctx.runMutation(internal.dishImages.releaseImageSlot, {});
      if (!isQuotaFailure(error)) throw error;
      return placeholder;
    }

    const prompt =
      imagePrompt.trim().length > 40
        ? imagePrompt.trim()
        : buildStrictFoodImagePrompt(dishName, [], imagePrompt);
    let outcome: Awaited<ReturnType<typeof generateGeminiImage>>;
    try {
      outcome = await generateGeminiImage(prompt, process.env);
    } catch (error) {
      outcome = { ok: false, providerFailure: true };
      console.error("[images] ensureDishImage:", error);
    }

    if (!outcome.ok) {
      await ctx.runMutation(internal.dishImages.releaseImageSlot, {});
      if (outcome.providerFailure) {
        await refundProviderAttempt(
          ctx,
          anonSession,
          "imageBatches",
          new Error("HTTP 503"),
        );
      }
      return placeholder;
    }

    const stored = await storeDishImage(ctx, outcome.bytes, outcome.mimeType);
    if (!stored) {
      // The image was generated (and billed). Keep the daily slot.
      return placeholder;
    }
    await ctx.runMutation(internal.dishImages.storeCachedImage, {
      dishName,
      imageUrl: stored.imageUrl,
      imagePrompt: prompt,
      storageId: stored.storageId,
    });
    return { imageUrl: stored.imageUrl, source: "generated" as const };
  },
});

// ──────────────────────────────────────────────────────────────────────────────
// Plazam — Analyze a dish photo → return dish name + full recipe
// ──────────────────────────────────────────────────────────────────────────────

export interface PlazamRecipe {
  dishName: string;
  description: string;
  servings: number;
  prepTime: number; // minutes
  cookTime: number; // minutes
  ingredients: { quantity: string; name: string }[];
  steps: string[];
  tips: string;
  imagePrompt: string;
}

export const analyzeDishPhoto = action({
  args: {
    imageUrl: v.string(),
    anonSession: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      success: v.literal(true),
      dishName: v.string(),
      description: v.string(),
      servings: v.number(),
      prepTime: v.number(),
      cookTime: v.number(),
      ingredients: v.array(
        v.object({ quantity: v.string(), name: v.string() }),
      ),
      steps: v.array(v.string()),
      tips: v.string(),
      imagePrompt: v.string(),
    }),
    v.object({
      success: v.literal(false),
      error: v.string(),
    }),
  ),
  handler: async (ctx, { imageUrl, anonSession }) => {
    if (!isConvexStorageUrl(imageUrl)) {
      return { success: false as const, error: "Photo invalide" };
    }
    await gate(ctx, anonSession, "suggestionAttempts");
    const prompt = `Tu es un chef cuisinier expert en reconnaissance de plats. Analyse cette photo d'un plat cuisiné et retourne la recette complète.

INSTRUCTIONS :
- Identifie le nom du plat (si c'est un plat connu, utilise son nom exact)
- Estime les ingrédients et leurs quantités pour 2-4 personnes
- Écris les étapes de préparation détaillées
- Sois précis et pratique
- Réponds en français
- description : une phrase

Réponds UNIQUEMENT avec un objet JSON valide (pas de markdown, pas de texte autour) :
{
  "dishName": "Nom exact du plat",
  "description": "Une phrase appétissante",
  "servings": 4,
  "prepTime": 15,
  "cookTime": 30,
  "ingredients": [
    {"quantity": "2 cs", "name": "huile d'olive"},
    {"quantity": "500g", "name": "poulet"}
  ],
  "steps": [
    "Étape 1...",
    "Étape 2..."
  ],
  "tips": "Conseil du chef (optionnel)"
}

Si tu ne peux pas identifier un plat cuisiné (image floue, non-alimentaire, etc.), retourne :
{"error": "Impossible d'identifier un plat dans cette image"}`;

    try {
      const image = await loadInlineImage(imageUrl);
      const parsedJson = await callGeminiVision({
        prompt,
        imageBase64: image.base64,
        mimeType: image.mimeType,
        schema: {
          type: "object",
          properties: {
            dishName: { type: "string" },
            description: { type: "string" },
            servings: { type: "integer" },
            prepTime: { type: "integer" },
            cookTime: { type: "integer" },
            ingredients: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  quantity: { type: "string" },
                  name: { type: "string" },
                },
              },
            },
            steps: { type: "array", items: { type: "string" } },
            tips: { type: "string" },
            error: { type: "string" },
          },
        },
        apiKey: requireGeminiKey(process.env),
        timeoutMs: 25_000,
      });
      if (
        !parsedJson ||
        typeof parsedJson !== "object" ||
        Array.isArray(parsedJson)
      ) {
        return {
          success: false as const,
          error: "Impossible d'identifier un plat dans cette image",
        };
      }
      const parsed = parsedJson as Record<string, unknown>;

      if (parsed.error) {
        return { success: false as const, error: parsed.error as string };
      }

      await gate(ctx, anonSession, "suggestions");
      return {
        success: true as const,
        dishName: String(parsed.dishName ?? "Plat inconnu"),
        description: String(parsed.description ?? ""),
        servings: Number(parsed.servings ?? 4),
        prepTime: Number(parsed.prepTime ?? 15),
        cookTime: Number(parsed.cookTime ?? 30),
        ingredients: Array.isArray(parsed.ingredients)
          ? (
              parsed.ingredients as Array<{ quantity: string; name: string }>
            ).map(i => ({
              quantity: String(i.quantity ?? ""),
              name: String(i.name ?? ""),
            }))
          : [],
        steps: Array.isArray(parsed.steps)
          ? (parsed.steps as string[]).map(String)
          : [],
        tips: String(parsed.tips ?? ""),
        imagePrompt: buildStrictFoodImagePrompt(
          String(parsed.dishName ?? "Plat"),
          Array.isArray(parsed.ingredients)
            ? (parsed.ingredients as Array<{ name?: string }>).map(item =>
                String(item?.name ?? ""),
              )
            : [],
        ),
      };
    } catch (e) {
      console.error("analyzeDishPhoto error:", e);
      if (isUserQuotaMessage(errorText(e))) throw e;
      if (isProviderFailureMessage(errorText(e))) {
        const refunded = await refundProviderAttempt(
          ctx,
          anonSession,
          "suggestionAttempts",
          e,
        );
        return {
          success: false as const,
          error: refunded ? PROVIDER_OUTAGE_REFUNDED : PROVIDER_OUTAGE_ERROR,
        };
      }
      return {
        success: false as const,
        error: "L'analyse a échoué, réessaie avec une photo plus nette du plat",
      };
    }
  },
});

// Quick AI answer via Gemini
export const quickAiSearch = action({
  args: { query: v.string() },
  returns: v.string(),
  handler: async (ctx, { query }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Non authentifié");
    assertBoundedText(query, MAX_SEARCH_CHARS, "Question");
    await gate(ctx, undefined, "searches");
    try {
      const result = await callGeminiJson({
        prompt: `Tu es un assistant culinaire. Réponds de façon concise et utile en français.

DONNÉES UTILISATEUR :
${query}

FORMAT DE RÉPONSE — OBLIGATOIRE :
- Réponds UNIQUEMENT avec un objet JSON valide (pas de markdown, pas de texte hors JSON).
- L'objet DOIT contenir EXACTEMENT ces clés : answer (string).
- Les tableaux (ingredients, steps, extras) sont des arrays de strings.
- servings et calories sont des entiers.`,
        schema: {
          type: "object",
          properties: {
            answer: { type: "string", description: "Réponse courte et utile" },
          },
        },
        apiKey: requireGeminiKey(process.env),
      });
      return String(result.answer ?? JSON.stringify(result));
    } catch (error) {
      if (isProviderFailureMessage(errorText(error))) {
        const refunded = await refundProviderAttempt(
          ctx,
          undefined,
          "searches",
          error,
        );
        throw new Error(
          refunded ? PROVIDER_OUTAGE_REFUNDED : PROVIDER_OUTAGE_ERROR,
        );
      }
      throw error;
    }
  },
});

// ──────────────────────────────────────────────────────────────────────────────
// Image generation queue — Gemini images stored in Convex
//
// processPendingImages  — internalAction, drains jobs already queued (legacy)
// retryPendingImages    — internal, does not call Gemini (no automatic retries)
// ──────────────────────────────────────────────────────────────────────────────
async function processPendingImageJobs(ctx: ActionCtx): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
  details: string[];
}> {
  const jobs: Array<{
    _id: string;
    sessionId: string;
    dishName: string;
    imagePrompt: string;
  }> = await ctx.runQuery(internal.pendingImages.getPendingJobs, {});

  if (jobs.length === 0) {
    return {
      processed: 0,
      succeeded: 0,
      failed: 0,
      details: ["No pending image jobs found"],
    };
  }

  const details: string[] = [];
  let succeeded = 0;
  let failed = 0;

  const buildPrompt = (dishName: string, imagePrompt: string) => {
    // imagePrompt is already rewritten with strict ingredient fidelity in extractRecipe.
    // Prefacing with dish name again helps flux anchor the subject.
    const base = (imagePrompt || "").trim();
    if (base.length > 40) {
      return base;
    }
    return buildStrictFoodImagePrompt(dishName || "plated meal", [], base);
  };

  const budget = parseDailyImageBudget(process.env.GEMINI_DAILY_IMAGE_BUDGET);

  for (const job of jobs) {
    let providerFailure = false;
    let reserved = false;
    try {
      await ctx.runMutation(internal.pendingImages.updateImageJob, {
        id: job._id as never,
        status: "processing",
      });

      const slot = await ctx.runMutation(internal.dishImages.reserveImageSlot, {
        budget,
      });
      if (!slot.allowed) {
        await ctx.runMutation(internal.pendingImages.updateImageJob, {
          id: job._id as never,
          status: "done",
          imageUrl: DISH_IMAGE_PLACEHOLDER,
          providerFailure: false,
        });
        failed++;
        details.push(`budget ${job.dishName}`);
        if (job.sessionId) {
          await ctx
            .runMutation(internal.pendingImages.settleImageBatchQuota, {
              sessionId: job.sessionId,
            })
            .catch(() => {});
        }
        continue;
      }
      reserved = true;

      const outcome = await generateGeminiImage(
        buildPrompt(job.dishName, job.imagePrompt),
        process.env,
      );
      const stored = outcome.ok
        ? await storeDishImage(ctx, outcome.bytes, outcome.mimeType)
        : null;
      if (!outcome.ok) providerFailure = outcome.providerFailure;
      if (reserved && !stored) {
        await ctx.runMutation(internal.dishImages.releaseImageSlot, {});
        reserved = false;
      }

      if (stored) {
        await ctx.runMutation(internal.pendingImages.updateImageJob, {
          id: job._id as never,
          status: "done",
          imageUrl: stored.imageUrl,
          providerFailure: false,
        });
        await ctx.runMutation(internal.dishImages.storeCachedImage, {
          dishName: job.dishName,
          imageUrl: stored.imageUrl,
          imagePrompt: job.imagePrompt,
          storageId: stored.storageId,
        });
        succeeded++;
        details.push(`gemini ${job.dishName}`);
      } else {
        await ctx.runMutation(internal.pendingImages.updateImageJob, {
          id: job._id as never,
          status: "done",
          imageUrl: DISH_IMAGE_PLACEHOLDER,
          providerFailure,
        });
        failed++;
        details.push(`placeholder ${job.dishName}`);
      }
    } catch (e) {
      failed++;
      providerFailure = isProviderFailureMessage(errorText(e));
      if (reserved) {
        await ctx
          .runMutation(internal.dishImages.releaseImageSlot, {})
          .catch(() => {});
        reserved = false;
      }
      details.push(`placeholder ${job.dishName}: ${e}`);
      await ctx
        .runMutation(internal.pendingImages.updateImageJob, {
          id: job._id as never,
          status: "done",
          imageUrl: DISH_IMAGE_PLACEHOLDER,
          providerFailure,
        })
        .catch(() => {});
    }
    if (job.sessionId) {
      await ctx
        .runMutation(internal.pendingImages.settleImageBatchQuota, {
          sessionId: job.sessionId,
        })
        .catch(error => {
          console.error("[images] quota settle failed:", error);
        });
    }
  }

  // The queue is drained ten at a time. Continue so a larger batch can finish
  // and settle its charge (a stuck tail would keep the attempt counted).
  if (jobs.length === 10) {
    try {
      await ctx.scheduler.runAfter(
        0,
        internal.viktorTools.processPendingImages,
        {},
      );
    } catch (error) {
      console.error("[images] failed to continue image queue:", error);
    }
  }

  return { processed: jobs.length, succeeded, failed, details };
}

export const processPendingImages = internalAction({
  args: {},
  returns: v.object({
    processed: v.number(),
    succeeded: v.number(),
    failed: v.number(),
    details: v.array(v.string()),
  }),
  handler: async ctx => processPendingImageJobs(ctx),
});

export const retryPendingImages = internalAction({
  args: {},
  returns: v.object({
    processed: v.number(),
    succeeded: v.number(),
    failed: v.number(),
    details: v.array(v.string()),
  }),
  handler: async () => ({
    processed: 0,
    succeeded: 0,
    failed: 0,
    details: ["retries disabled"],
  }),
});

// ──────────────────────────────────────────────────────────────────────────────
// regenerateSeoPages — SEO rebuild is local (no Viktor)
//   node scripts/generate-seo-pages.mjs && git push
// ──────────────────────────────────────────────────────────────────────────────
export const regenerateSeoPages = action({
  args: {},
  returns: v.object({
    status: v.string(),
    message: v.string(),
  }),
  handler: async _ctx => {
    return {
      status: "manual",
      message:
        "SEO rebuild n'utilise plus Viktor. Lance localement: node scripts/generate-seo-pages.mjs puis push.",
    };
  },
});
