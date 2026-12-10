import { QUOTA_ERROR } from "../../convex/quotaPolicy";

const ANON_ID_KEY = "omq_anon_id_v1";
const SESSION_KEY = "omq_ai_session_v1";

type CachedSession = { token: string; exp: number };

let memorySession: CachedSession | null = null;

function readCache(): CachedSession | null {
  if (memorySession && memorySession.exp > Date.now() + 60_000)
    return memorySession;
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedSession;
    if (!parsed?.token || typeof parsed.exp !== "number") return null;
    if (parsed.exp <= Date.now() + 60_000) return null;
    memorySession = parsed;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(session: CachedSession): void {
  memorySession = session;
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Private mode can reject storage; the in-memory token still covers this tab.
  }
}

export function getOrCreateAnonId(): string {
  try {
    const existing = localStorage.getItem(ANON_ID_KEY);
    if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
  } catch {
    // fall through to a fresh id
  }
  const id = crypto.randomUUID();
  try {
    localStorage.setItem(ANON_ID_KEY, id);
  } catch {
    // still return the id so this page load can call the API
  }
  return id;
}

function convexSiteUrl(): string {
  const explicit = import.meta.env.VITE_CONVEX_SITE_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  return import.meta.env.VITE_CONVEX_URL.replace(
    ".convex.cloud",
    ".convex.site",
  ).replace(/\/$/, "");
}

/** Opaque session required for anonymous model calls. Logged-in users do not need one. */
export async function ensureAnonSession(): Promise<string> {
  const cached = readCache();
  if (cached) return cached.token;

  const response = await fetch(`${convexSiteUrl()}/ai/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ anonId: getOrCreateAnonId() }),
  });
  if (response.status === 429) {
    throw new Error(QUOTA_ERROR);
  }
  if (!response.ok) {
    throw new Error("Session anonyme refusée");
  }
  const data = (await response.json()) as {
    token?: string;
    expiresAt?: number;
  };
  if (!data.token || typeof data.expiresAt !== "number") {
    throw new Error("Session anonyme refusée");
  }
  writeCache({ token: data.token, exp: data.expiresAt });
  return data.token;
}

const QUOTA_RE = /429|spending cap|quota|rate limit|resource_exhausted/i;

export function isQuotaError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return QUOTA_RE.test(raw);
}

/** Same copy the generator already shows for provider 429s. */
export function quotaUserMessage(
  err: unknown,
  lang: string,
  generic: string,
): string {
  if (!isQuotaError(err)) return generic;
  return lang === "fr"
    ? "Le service IA est temporairement saturé (quota mensuel atteint). Réessaie un peu plus tard."
    : "The AI service is temporarily over quota. Please try again later.";
}
