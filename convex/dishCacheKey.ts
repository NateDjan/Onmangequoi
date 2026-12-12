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

/** Words that change plating, not the dish. Dropped only for the near-duplicate key. */
const METHOD_AND_SEASONING = new Set([
  "braise",
  "braisee",
  "cru",
  "crue",
  "cuit",
  "cuite",
  "dore",
  "doree",
  "farci",
  "farcie",
  "four",
  "gratine",
  "gratinee",
  "grille",
  "grillee",
  "marine",
  "marinee",
  "mijote",
  "mijotee",
  "pane",
  "panee",
  "poele",
  "poelee",
  "roti",
  "rotie",
  "saute",
  "sautee",
  "vapeur",
  "ail",
  "basilic",
  "beurre",
  "herbe",
  "herbes",
  "huile",
  "laurier",
  "persil",
  "poivre",
  "romarin",
  "sel",
  "thym",
]);

const NO_SINGULAR = new Set([
  "ananas",
  "couscous",
  "mais",
  "pois",
  "radis",
  "riz",
]);

function singularizeToken(token: string): string {
  if (NO_SINGULAR.has(token)) return token;
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

/** Stored key for new photos. Plurals share one row; the legacy key stays searchable. */
export function canonicalDishCacheKey(name: string): string {
  const base = normalizeDishCacheKey(name);
  if (!base) return "";
  return base.split(" ").map(singularizeToken).sort().join(" ");
}

/**
 * Near-duplicate key. Empty when fewer than two food words would remain,
 * so "poulet rôti" does not reuse a photo of a different chicken dish.
 */
export function familyDishCacheKey(name: string): string {
  const canonical = canonicalDishCacheKey(name);
  if (!canonical) return "";
  const tokens = canonical
    .split(" ")
    .filter(token => !METHOD_AND_SEASONING.has(token));
  if (tokens.length < 2) return "";
  return tokens.join(" ");
}

/** Exact key, legacy key, then the family key. First hit wins. */
export function dishCacheLookupKeys(name: string): string[] {
  const keys: string[] = [];
  const add = (key: string) => {
    if (key && !keys.includes(key)) keys.push(key);
  };
  add(canonicalDishCacheKey(name));
  add(normalizeDishCacheKey(name));
  add(familyDishCacheKey(name));
  return keys;
}
