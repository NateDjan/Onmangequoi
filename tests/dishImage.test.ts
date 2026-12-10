import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalizeDishCacheKey } from "../convex/dishCacheKey.ts";
import {
  DISH_IMAGE_PLACEHOLDER,
  GEMINI_IMAGE_MODEL,
  extractGeminiInlineImage,
  requireGeminiKey,
} from "../convex/geminiImage.ts";

describe("dish image cache key", () => {
  test("matches accent, stopword, and word-order variants", () => {
    const a = normalizeDishCacheKey("Poulet rôti au thym");
    const b = normalizeDishCacheKey("Thym et poulet roti");
    assert.equal(a, b);
    assert.equal(a, "poulet roti thym");
  });

  test("is idempotent and keeps distinct dishes apart", () => {
    const key = normalizeDishCacheKey("Soupe de tomates");
    assert.equal(normalizeDishCacheKey(key), key);
    assert.notEqual(key, normalizeDishCacheKey("Poulet rôti"));
  });
});

describe("gemini image response", () => {
  test("uses the model named in the Gemini image guide", () => {
    assert.equal(GEMINI_IMAGE_MODEL, "gemini-3.1-flash-lite-image");
    assert.equal(DISH_IMAGE_PLACEHOLDER.includes("onmangequoi.net"), true);
  });

  test("reads inline image bytes and ignores a text-only reply", () => {
    const parsed = extractGeminiInlineImage({
      candidates: [
        {
          content: {
            parts: [
              { text: "voici" },
              { inlineData: { mimeType: "image/png", data: "aGVsbG8=" } },
            ],
          },
        },
      ],
    });
    assert.deepEqual(parsed, { mimeType: "image/png", data: "aGVsbG8=" });
    assert.equal(extractGeminiInlineImage({ candidates: [{ content: { parts: [{ text: "non" }] } }] }), null);
  });

  test("gemini key is env-only", () => {
    assert.equal(requireGeminiKey({ GEMINI_API_KEY: "  key  " }), "key");
    assert.throws(() => requireGeminiKey({}), /GEMINI_API_KEY manquant/);
  });
});
