import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  GEMINI_TEXT_MAX_OUTPUT_TOKENS,
  GEMINI_TEXT_MODELS,
  GEMINI_VISION_MODELS,
  callGeminiJson,
  callGeminiVision,
  geminiGenerateContentUrl,
  toGeminiResponseSchema,
} from "../convex/geminiText.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function geminiTextPayload(text: string) {
  return { candidates: [{ content: { parts: [{ text }] } }] };
}

describe("gemini text", () => {
  test("uses flash-lite then flash and never puts the key in the URL", async () => {
    const seen: Array<{ url: string; key: string | null; body: unknown }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seen.push({
        url,
        key: headers.get("x-goog-api-key"),
        body: JSON.parse(String(init?.body)),
      });
      if (url.includes("gemini-2.5-flash-lite")) {
        return jsonResponse({ error: { message: "locked" } }, 403);
      }
      return jsonResponse(geminiTextPayload(JSON.stringify({ answer: "ok" })));
    };

    const result = await callGeminiJson({
      prompt: "Dis bonjour",
      schema: {
        type: "object",
        properties: { answer: { type: "string", description: "Réponse" } },
      },
      apiKey: "secret-key",
      fetchImpl,
      models: GEMINI_TEXT_MODELS,
    });

    assert.equal(result.answer, "ok");
    assert.equal(seen.length, 2);
    assert.equal(seen[0].url, geminiGenerateContentUrl("gemini-2.5-flash-lite"));
    assert.equal(seen[1].url, geminiGenerateContentUrl("gemini-2.5-flash"));
    assert.deepEqual(GEMINI_TEXT_MODELS, [
      "gemini-2.5-flash-lite",
      "gemini-2.5-flash",
    ]);
    assert.deepEqual(GEMINI_VISION_MODELS, [
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
    ]);
    for (const call of seen) {
      assert.equal(call.url.includes("secret-key"), false);
      assert.equal(call.key, "secret-key");
      const generation = (call.body as { generationConfig: Record<string, unknown> }).generationConfig;
      assert.equal(generation.responseMimeType, "application/json");
      assert.equal(generation.maxOutputTokens, GEMINI_TEXT_MAX_OUTPUT_TOKENS);
      assert.deepEqual(generation.thinkingConfig, { thinkingBudget: 0 });
      assert.equal(
        (generation.responseSchema as { type: string }).type,
        "OBJECT",
      );
    }
  });

  test("error text does not include the api key", async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ error: { message: "bad key secret-key" } }, 400);
    await assert.rejects(
      () =>
        callGeminiJson({
          prompt: "x",
          schema: { type: "object", properties: { answer: { type: "string" } } },
          apiKey: "secret-key",
          fetchImpl,
          models: ["gemini-2.5-flash"],
        }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.equal(message.includes("secret-key"), false);
        assert.equal(message.includes("[redacted]"), true);
        return true;
      },
    );
  });

  test("vision sends inline image data", async () => {
    let body: { contents: Array<{ parts: Array<Record<string, unknown>> }> } | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse(geminiTextPayload(JSON.stringify([{ name: "tomate", confidence: "haute", category: "légume" }])));
    };
    const parsed = await callGeminiVision({
      prompt: "liste",
      imageBase64: "aGVsbG8=",
      mimeType: "image/jpeg",
      schema: {
        type: "array",
        items: {
          type: "object",
          properties: { name: { type: "string" } },
        },
      },
      apiKey: "secret-key",
      fetchImpl,
      models: ["gemini-2.5-flash"],
    });
    assert.ok(Array.isArray(parsed));
    const parts = body?.contents[0]?.parts ?? [];
    assert.equal(parts[1]?.inline_data && (parts[1].inline_data as { data: string }).data, "aGVsbG8=");
    assert.equal(toGeminiResponseSchema({ type: "array", items: { type: "string" } }).type, "ARRAY");
    const generation = (body as unknown as { generationConfig: { thinkingConfig: { thinkingBudget: number } } }).generationConfig;
    assert.equal(generation.thinkingConfig.thinkingBudget, 0);
  });

  test("vision tries flash before flash-lite", async () => {
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      seen.push(String(input));
      return jsonResponse(geminiTextPayload(JSON.stringify({ dishName: "riz" })));
    };
    await callGeminiVision({
      prompt: "liste",
      imageBase64: "aGVsbG8=",
      mimeType: "image/jpeg",
      schema: { type: "object", properties: { dishName: { type: "string" } } },
      apiKey: "secret-key",
      fetchImpl,
    });
    assert.equal(seen[0], geminiGenerateContentUrl("gemini-2.5-flash"));
    assert.equal(seen.length, 1);
  });
});
