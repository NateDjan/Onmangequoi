import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  QUOTA_ERROR,
  USAGE_LIMITS,
  assertBoundedText,
  assertSuggestInput,
  isAllowedAiOrigin,
  isConvexStorageUrl,
  isOverLimit,
  requireFalKey,
} from "../convex/quotaPolicy.ts";
import {
  hmacSha256Hex,
  stripeTimestampFresh,
  verifyStripeSignature,
} from "../convex/stripeSignature.ts";

describe("quota", () => {
  test("free plan is 3 suggestions, anonymous is 1", () => {
    assert.equal(USAGE_LIMITS.free.suggestions, 3);
    assert.equal(USAGE_LIMITS.anon.suggestions, 1);
    assert.ok(USAGE_LIMITS.pro.suggestions > USAGE_LIMITS.free.suggestions);
  });

  test("overLimit is strict", () => {
    assert.equal(isOverLimit(0, 1), false);
    assert.equal(isOverLimit(1, 1), true);
  });

  test("suggest input rejects oversized ingredients and unknown modes", () => {
    assert.doesNotThrow(() => assertSuggestInput({ ingredients: "tomate, riz" }));
    assert.throws(() => assertSuggestInput({ ingredients: "x".repeat(9000) }), /400/);
    assert.throws(() => assertSuggestInput({ ingredients: "riz", planMode: "nope" }), /400/);
    assert.throws(() => assertSuggestInput({ ingredients: "riz", servings: 99 }), /400/);
  });

  test("bounded text and storage urls", () => {
    assert.doesNotThrow(() => assertBoundedText("ok", 2, "Champ"));
    assert.throws(() => assertBoundedText("trop", 2, "Champ"), /400/);
    assert.equal(
      isConvexStorageUrl("https://happy-animal-123.convex.cloud/api/storage/abc"),
      true,
    );
    assert.equal(isConvexStorageUrl("https://example.com/api/storage/abc"), false);
    assert.equal(
      isConvexStorageUrl("http://happy-animal-123.convex.cloud/api/storage/abc"),
      false,
    );
  });

  test("anonymous session origin allowlist", () => {
    assert.equal(isAllowedAiOrigin("https://onmangequoi.net"), true);
    assert.equal(isAllowedAiOrigin("https://evil.example"), false);
  });

  test("fal key is env-only", () => {
    assert.equal(requireFalKey({ FAL_KEY: "  abc  " }), "abc");
    assert.throws(() => requireFalKey({}), /FAL_KEY manquant/);
    assert.equal(QUOTA_ERROR.includes("429"), true);
  });
});

describe("stripe signature", () => {
  test("rejects timestamps outside the 5 minute window", () => {
    const now = 1_700_000_000;
    assert.equal(stripeTimestampFresh(now, now), true);
    assert.equal(stripeTimestampFresh(now - 301, now), false);
    assert.equal(stripeTimestampFresh(now + 301, now), false);
  });

  test("accepts a fresh signature and rejects a stale one", async () => {
    const secret = "whsec_test";
    const payload = '{"id":"evt_1"}';
    const now = 1_700_000_000;
    const signature = await hmacSha256Hex(secret, `${now}.${payload}`);
    const header = `t=${now},v1=${signature}`;
    assert.equal(await verifyStripeSignature(payload, header, secret, now), true);
    assert.equal(await verifyStripeSignature(payload, header, secret, now + 600), false);
    assert.equal(await verifyStripeSignature(payload, header, "", now), false);
    assert.equal(await verifyStripeSignature(payload, `t=${now},v1=deadbeef`, secret, now), false);
  });
});
