/**
 * Cache key for dish photos.
 * Accent-insensitive, punctuation-insensitive, and order-insensitive so
 * "Poulet rôti au thym" and "Thym et poulet roti" share one stored image.
 */
const STOPWORDS = new Set([
  "a",
  "au",
  "aux",
  "avec",
  "d",
  "de",
  "des",
  "du",
  "en",
  "et",
  "l",
  "la",
  "le",
  "les",
  "ou",
  "pour",
  "sur",
  "un",
  "une",
  "and",
  "of",
  "the",
  "with",
]);

export function normalizeDishCacheKey(name: string): string {
  const stripped = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!stripped) return "";
  const tokens = stripped.split(/\s+/).filter(Boolean);
  const meaningful = tokens.filter(token => !STOPWORDS.has(token));
  const chosen = meaningful.length > 0 ? meaningful : tokens;
  return [...chosen].sort().join(" ");
}
