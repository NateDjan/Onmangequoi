/**
 * Stripe webhook signature checks (HMAC-SHA256, no Stripe SDK).
 * Refuses stale timestamps. Default tolerance matches Stripe: 5 minutes.
 */

export const STRIPE_TIMESTAMP_TOLERANCE_SEC = 5 * 60;

export function parseStripeSignature(
  header: string,
): { timestamp: number; signatures: string[] } | null {
  const parts = header
    .split(",")
    .reduce<Record<string, string[]>>((acc, part) => {
      const eq = part.indexOf("=");
      if (eq === -1) return acc;
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (!key || !value) return acc;
      if (!acc[key]) acc[key] = [];
      acc[key].push(value);
      return acc;
    }, {});

  const timestampRaw = parts.t?.[0];
  const signatures = parts.v1 ?? [];
  if (!timestampRaw || signatures.length === 0) return null;
  const timestamp = Number(timestampRaw);
  if (!Number.isFinite(timestamp)) return null;
  return { timestamp, signatures };
}

export function stripeTimestampFresh(
  timestampSec: number,
  nowSec: number,
  toleranceSec = STRIPE_TIMESTAMP_TOLERANCE_SEC,
): boolean {
  if (!Number.isFinite(timestampSec) || !Number.isFinite(nowSec)) return false;
  return Math.abs(nowSec - timestampSec) <= toleranceSec;
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

export async function hmacSha256Hex(
  secret: string,
  payload: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const computed = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(computed))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyStripeSignature(
  payload: string,
  sigHeader: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!secret) return false;
  try {
    const parsed = parseStripeSignature(sigHeader);
    if (!parsed) return false;
    if (!stripeTimestampFresh(parsed.timestamp, nowSec)) return false;
    const expected = await hmacSha256Hex(
      secret,
      `${parsed.timestamp}.${payload}`,
    );
    return parsed.signatures.some(signature =>
      timingSafeEqualHex(expected, signature),
    );
  } catch {
    return false;
  }
}
