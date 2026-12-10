/**
 * Dish photos via the Gemini API (Google AI Studio), not fal.ai.
 *
 * Model: gemini-3.1-flash-lite-image (Nano Banana 2 Lite).
 * The image-generation guide calls it the fastest and cheapest Gemini image
 * model, and the migration target from the deprecated gemini-2.5-flash-image.
 * https://ai.google.dev/gemini-api/docs/image-generation
 *
 * Free tier for this model is "Not available" on the pricing page (input and
 * output). Paid 1K output is listed there as $0.0336 per image.
 * https://ai.google.dev/gemini-api/docs/pricing
 */

export const GEMINI_IMAGE_MODEL = "gemini-3.1-flash-lite-image";

export const DISH_IMAGE_PLACEHOLDER = "https://onmangequoi.net/hero-default.webp";

const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent`;

export type InlineImage = { mimeType: string; data: string };

export function extractGeminiInlineImage(payload: unknown): InlineImage | null {
  if (!payload || typeof payload !== "object") return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;
  for (const candidate of candidates) {
    const parts = (candidate as { content?: { parts?: unknown } })?.content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      const record = part as {
        inlineData?: { mimeType?: string; data?: string };
        inline_data?: { mime_type?: string; data?: string };
      };
      const mimeType = record.inlineData?.mimeType ?? record.inline_data?.mime_type;
      const data = record.inlineData?.data ?? record.inline_data?.data;
      if (mimeType?.startsWith("image/") && data) {
        return { mimeType, data };
      }
    }
  }
  return null;
}

export function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function requireGeminiKey(env: { GEMINI_API_KEY?: string }): string {
  const key = env.GEMINI_API_KEY?.trim() ?? "";
  if (!key) {
    throw new Error(
      "GEMINI_API_KEY manquant : définis la variable d'environnement Convex GEMINI_API_KEY.",
    );
  }
  return key;
}

/** Returns image bytes, or null when Gemini refuses, rate-limits, or errors. */
export async function generateGeminiImage(
  prompt: string,
  env: { GEMINI_API_KEY?: string },
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  let key: string;
  try {
    key = requireGeminiKey(env);
  } catch (error) {
    console.error("[gemini-image]", error instanceof Error ? error.message : error);
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 50_000);
  try {
    const response = await fetch(GEMINI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: "1:1" },
        },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.error(`[gemini-image] HTTP ${response.status}`);
      return null;
    }
    const payload = (await response.json()) as unknown;
    const image = extractGeminiInlineImage(payload);
    if (!image) {
      console.error("[gemini-image] response had no inline image");
      return null;
    }
    return { bytes: decodeBase64(image.data), mimeType: image.mimeType };
  } catch (error) {
    console.error("[gemini-image]", error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
