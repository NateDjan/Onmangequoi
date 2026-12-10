import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { isAllowedAiOrigin, QUOTA_ERROR } from "./quotaPolicy";

function clientIp(req: Request): string | null {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = req.headers.get("x-real-ip")?.trim();
  return real || null;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`omq-anon-ip-v1:${value}`),
  );
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (isAllowedAiOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function json(req: Request, body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(req),
    },
  });
}

export const openAiSessionOptions = httpAction(async (_ctx, req) => {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
});

export const openAiSession = httpAction(async (ctx, req) => {
  let anonId = "";
  try {
    const body = (await req.json()) as { anonId?: unknown };
    anonId = typeof body.anonId === "string" ? body.anonId : "";
  } catch {
    return json(req, { error: "Bad request" }, 400);
  }

  const ip = clientIp(req);
  try {
    const result = await ctx.runMutation(
      internal.aiAccess.openAnonymousSession,
      {
        anonId,
        ipHash: ip ? await sha256Hex(ip) : null,
      },
    );
    return json(req, result, 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes(QUOTA_ERROR) || /quota/i.test(message)) {
      return json(req, { error: QUOTA_ERROR }, 429);
    }
    return json(req, { error: "Bad request" }, 400);
  }
});
