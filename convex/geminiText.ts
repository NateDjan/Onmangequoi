/**
 * Text and vision calls for the Gemini API (Google AI Studio).
 * Recipes use gemini-2.5-flash-lite first (thinking off by default, ~6× cheaper
 * output than Flash). Flash is the fallback when lite returns nothing usable.
 * Vision stays on Flash first: receipt and fridge photos need the stronger model.
 * Thinking is forced off on both so a Flash fallback cannot spend a hidden
 * thinking budget (Flash thinks by default, billed as output).
 * The API key is sent only in the x-goog-api-key header.
 * https://ai.google.dev/gemini-api/docs/text-generation
 * https://ai.google.dev/gemini-api/docs/pricing
 */

export const GEMINI_TEXT_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
] as const;

/** Receipt and fridge photos stay on the stronger model, with lite as fallback. */
export const GEMINI_VISION_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
] as const;

/** Hard stop so a weekly plan cannot run away to the 65k output ceiling. */
export const GEMINI_TEXT_MAX_OUTPUT_TOKENS = 16_384;

export type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  description?: string;
  required?: string[];
};

export function geminiGenerateContentUrl(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

export function toGeminiResponseSchema(schema: JsonSchema): Record<string, unknown> {
  const type = (schema.type ?? "object").toLowerCase();
  const geminiType =
    type === "object"
      ? "OBJECT"
      : type === "array"
        ? "ARRAY"
        : type === "integer" || type === "number"
          ? "INTEGER"
          : type === "boolean"
            ? "BOOLEAN"
            : "STRING";
  const out: Record<string, unknown> = { type: geminiType };
  if (schema.description) out.description = schema.description;
  if (schema.properties) {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [key, value] of Object.entries(schema.properties)) {
      properties[key] = toGeminiResponseSchema(value);
      required.push(key);
    }
    out.properties = properties;
    out.required = schema.required ?? required;
  }
  if (schema.items) out.items = toGeminiResponseSchema(schema.items);
  return out;
}

export function extractGeminiText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return "";
  const parts = (candidates[0] as { content?: { parts?: unknown } }).content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map(part => {
      if (!part || typeof part !== "object") return "";
      const text = (part as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("")
    .trim();
}

export function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join("[redacted]");
}

type FetchLike = typeof fetch;

async function postGemini(args: {
  model: string;
  apiKey: string;
  body: unknown;
  fetchImpl: FetchLike;
  timeoutMs: number;
}): Promise<{ ok: true; payload: unknown } | { ok: false; status: number; detail: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), args.timeoutMs);
  try {
    const response = await args.fetchImpl(geminiGenerateContentUrl(args.model), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": args.apiKey,
      },
      body: JSON.stringify(args.body),
      signal: controller.signal,
    });
    const raw = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        detail: redactSecret(raw, args.apiKey).slice(0, 300),
      };
    }
    try {
      return { ok: true, payload: JSON.parse(raw) as unknown };
    } catch {
      return { ok: false, status: response.status, detail: "Réponse Gemini illisible" };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      status: 0,
      detail: redactSecret(message, args.apiKey).slice(0, 300),
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function callGeminiJson(args: {
  prompt: string;
  schema: JsonSchema;
  apiKey: string;
  fetchImpl?: FetchLike;
  models?: readonly string[];
  timeoutMs?: number;
}): Promise<Record<string, unknown>> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const models = args.models ?? GEMINI_TEXT_MODELS;
  const timeoutMs = args.timeoutMs ?? 55_000;
  const body = {
    contents: [{ role: "user", parts: [{ text: args.prompt }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: toGeminiResponseSchema(args.schema),
      maxOutputTokens: GEMINI_TEXT_MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingBudget: 0 },
    },
  };

  let lastDetail = "aucun modèle";
  for (const model of models) {
    const result = await postGemini({
      model,
      apiKey: args.apiKey,
      body,
      fetchImpl,
      timeoutMs,
    });
    if (!result.ok) {
      lastDetail = `HTTP ${result.status}: ${result.detail}`;
      console.error(`[gemini-text] model=${model} failed: ${lastDetail}`);
      continue;
    }
    const text = extractGeminiText(result.payload);
    if (!text) {
      lastDetail = `model=${model} empty output`;
      console.error(`[gemini-text] ${lastDetail}`);
      continue;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        lastDetail = `model=${model} JSON root is not an object`;
        continue;
      }
      return parsed as Record<string, unknown>;
    } catch {
      lastDetail = `model=${model} invalid JSON`;
      continue;
    }
  }
  throw new Error(`Gemini text failed: ${lastDetail}`);
}

export async function callGeminiVision(args: {
  prompt: string;
  imageBase64: string;
  mimeType: string;
  schema: JsonSchema;
  apiKey: string;
  fetchImpl?: FetchLike;
  models?: readonly string[];
  timeoutMs?: number;
}): Promise<unknown> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const models = args.models ?? GEMINI_VISION_MODELS;
  const timeoutMs = args.timeoutMs ?? 25_000;
  const body = {
    contents: [
      {
        role: "user",
        parts: [
          { text: args.prompt },
          { inline_data: { mime_type: args.mimeType, data: args.imageBase64 } },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: toGeminiResponseSchema(args.schema),
      maxOutputTokens: GEMINI_TEXT_MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingBudget: 0 },
    },
  };

  let lastDetail = "aucun modèle";
  for (const model of models) {
    const result = await postGemini({
      model,
      apiKey: args.apiKey,
      body,
      fetchImpl,
      timeoutMs,
    });
    if (!result.ok) {
      lastDetail = `HTTP ${result.status}: ${result.detail}`;
      console.error(`[gemini-vision] model=${model} failed: ${lastDetail}`);
      continue;
    }
    const text = extractGeminiText(result.payload);
    if (!text) {
      lastDetail = `model=${model} empty output`;
      continue;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      lastDetail = `model=${model} invalid JSON`;
      continue;
    }
  }
  throw new Error(`Gemini vision failed: ${lastDetail}`);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}
