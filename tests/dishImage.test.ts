import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalizeDishCacheKey } from "../convex/dishCacheKey.ts";
import { dishImageResult, isStorageId } from "../convex/dishImageRoute.ts";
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

describe("dish image route", () => {
  test("rejects a malformed id before storage is called", async () => {
    let called = false;
    const response = await dishImageResult("not an id", async () => {
      called = true;
      return null;
    });
    assert.equal(response.status, 400);
    assert.equal(called, false);
    assert.equal(isStorageId("!!!"), false);
  });

  test("returns 404 when the id is well formed but unknown", async () => {
    const response = await dishImageResult("kg2aaaaaaaaaaaaaaaaaaaaaaa", async () => null);
    assert.equal(response.status, 404);
  });

  test("returns 400 if storage throws on the id", async () => {
    const response = await dishImageResult("kg2aaaaaaaaaaaaaaaaaaaaaaa", async () => {
      throw new Error("Invalid ID");
    });
    assert.equal(response.status, 400);
  });

  test("serves a stored blob", async () => {
    const response = await dishImageResult("kg2aaaaaaaaaaaaaaaaaaaaaaa", async () => {
      return new Blob([Uint8Array.from([1, 2, 3])], { type: "image/jpeg" });
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  });
});
