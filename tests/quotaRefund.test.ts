import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isProviderHttpFailure } from "../convex/geminiImage.ts";
import {
  explainAiFailure,
  isProviderFailureMessage,
  isUserQuotaMessage,
  PROVIDER_OUTAGE_ERROR,
  PROVIDER_OUTAGE_REFUNDED,
  QUOTA_ERROR,
  refundedUsage,
  ZERO_USAGE,
} from "../convex/quotaPolicy.ts";

const GEMINI_429 =
  'Gemini text failed: HTTP 429: {"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}';

const SPENDING_CAP =
  'Gemini text failed: HTTP 429: {"error":{"code":429,"message":"Your project has exceeded its monthly spending cap.","status":"RESOURCE_EXHAUSTED"}}';

describe("provider failure vs daily limit", () => {
  test("the app's own quota is not a provider outage", () => {
    assert.equal(isUserQuotaMessage(QUOTA_ERROR), true);
    assert.equal(isUserQuotaMessage(`Uncaught Error: ${QUOTA_ERROR}`), true);
    assert.equal(isProviderFailureMessage(QUOTA_ERROR), false);
    assert.equal(
      isProviderFailureMessage(`Server Error ${QUOTA_ERROR}`),
      false,
    );
  });

  test("gemini 429, spending cap, 5xx, and network failures are provider outages", () => {
    assert.equal(isProviderFailureMessage(GEMINI_429), true);
    assert.equal(isProviderFailureMessage(SPENDING_CAP), true);
    assert.equal(isUserQuotaMessage(GEMINI_429), false);
    assert.equal(
      isProviderFailureMessage("Gemini text failed: HTTP 503: unavailable"),
      true,
    );
    assert.equal(
      isProviderFailureMessage("Gemini text failed: HTTP 500: backend"),
      true,
    );
    assert.equal(
      isProviderFailureMessage("Gemini vision failed: HTTP 0: fetch failed"),
      true,
    );
    assert.equal(
      isProviderFailureMessage(
        "Gemini text failed: HTTP 0: The operation was aborted",
      ),
      true,
    );
    assert.equal(
      isProviderFailureMessage("GEMINI_API_KEY manquant : définis la variable"),
      true,
    );
    assert.equal(isProviderHttpFailure(429), true);
    assert.equal(isProviderHttpFailure(0), true);
    assert.equal(isProviderHttpFailure(502), true);
    assert.equal(isProviderHttpFailure(400), false);
    assert.equal(isProviderHttpFailure(200), false);
  });

  test("a model reply that is merely empty or invalid still counts", () => {
    assert.equal(
      isProviderFailureMessage(
        "Gemini text failed: model=gemini-2.5-flash-lite empty output",
      ),
      false,
    );
    assert.equal(
      isProviderFailureMessage(
        "Gemini text failed: model=gemini-2.5-flash invalid JSON",
      ),
      false,
    );
    assert.equal(
      isProviderFailureMessage("Impossible de générer le menu"),
      false,
    );
    assert.equal(isProviderFailureMessage(PROVIDER_OUTAGE_ERROR), false);
    assert.equal(isProviderFailureMessage(PROVIDER_OUTAGE_REFUNDED), false);
  });
});

describe("refunded usage", () => {
  test("a delivered suggestion is never undone", () => {
    const counts = { ...ZERO_USAGE, suggestions: 1, suggestionAttempts: 1 };
    assert.equal(refundedUsage(counts, "suggestions"), null);
    assert.equal(counts.suggestions, 1);
  });

  test("a failed attempt steps back by one and leaves the daily suggestion in place", () => {
    const next = refundedUsage(
      { ...ZERO_USAGE, suggestions: 0, suggestionAttempts: 1, vision: 2 },
      "suggestionAttempts",
    );
    assert.equal(next?.suggestionAttempts, 0);
    assert.equal(next?.suggestions, 0);
    assert.equal(next?.vision, 2);
  });

  test("does not go below zero", () => {
    assert.equal(refundedUsage({ ...ZERO_USAGE }, "suggestionAttempts"), null);
    assert.equal(refundedUsage({ ...ZERO_USAGE }, "imageBatches"), null);
  });
});

describe("user facing copy", () => {
  test("daily limit keeps the existing upsell and does not mention the monthly cap", () => {
    const message = explainAiFailure(QUOTA_ERROR, "fr", "Oups");
    assert.match(message, /limite de 3 suggestions gratuites/);
    assert.match(message, /Passe à Pro/);
    assert.equal(message.includes("quota mensuel"), false);
    assert.equal(message.includes("décompté"), false);
  });

  test("a refunded provider outage says the attempt was not counted", () => {
    const wrapped = `[CONVEX A(viktorTools:suggestMenus)] Server Error Uncaught Error: ${PROVIDER_OUTAGE_REFUNDED}`;
    assert.equal(
      explainAiFailure(wrapped, "fr", "Oups"),
      "Notre IA est momentanément indisponible, réessaie dans quelques minutes — ton essai n'a pas été décompté.",
    );
  });

  test("a provider failure that was not refunded does not claim the attempt was free", () => {
    const message = explainAiFailure(GEMINI_429, "fr", "Oups");
    assert.match(message, /momentanément indisponible/);
    assert.equal(message.includes("décompté"), false);
    assert.equal(message.includes("quota mensuel"), false);
    assert.equal(
      explainAiFailure(PROVIDER_OUTAGE_ERROR, "en", "Oops").includes(
        "not counted",
      ),
      false,
    );
  });

  test("other errors stay on the generic copy", () => {
    assert.equal(
      explainAiFailure("Impossible de générer le menu", "fr", "Oups !"),
      "Oups !",
    );
  });
});
