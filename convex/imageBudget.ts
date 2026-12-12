/**
 * Global ceiling on paid Gemini dish photos, across every user.
 * 30 images × $0.0336 ≈ $1/day if the env var is left unset.
 * Set GEMINI_DAILY_IMAGE_BUDGET=0 to serve placeholders only.
 */

export const DEFAULT_DAILY_IMAGE_BUDGET = 30;

export function parseDailyImageBudget(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DAILY_IMAGE_BUDGET;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_DAILY_IMAGE_BUDGET;
  return Math.min(10_000, Math.floor(parsed));
}
