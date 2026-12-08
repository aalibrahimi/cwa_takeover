/**
 * POST /api/social/draft
 *
 * Writes a batch of posts for the studio's Instagram page and hands them back. Saves nothing and publishes
 * nothing: the desktop app shows the batch to a founder, who says yes or no to each post.
 *   Body: { count?: number, avoid?: string[] }   avoid = titles already written
 *   200 { status: "ok", posts: [{ title, slides, caption }] }
 *
 * It costs money, so it needs both the desktop app's signed request (../../email/signedRequest.ts) and, in
 * `x-user-token`, the Supabase token of a signed-in CEO or COO.
 *
 * Env: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE, EMAIL_HMAC_SECRET.
 */

import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { readSignedBody } from "../../email/signedRequest";
import { FOUNDER_RANK, userFromToken } from "../../../../lib/appAuth";
import { draftWeek } from "../../../../lib/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const app = new Hono().basePath("/api/social");
app.use("/*", cors({ origin: "*", allowHeaders: ["Content-Type", "Authorization", "timestamp", "x-user-token"], allowMethods: ["POST", "OPTIONS"], maxAge: 600 }));

app.post("/draft", async (c) => {
  const raw = await readSignedBody(c);
  const user = await userFromToken(c.req.header("x-user-token")?.trim());
  if (!user) return c.json({ error: "Sign in to the app again, then retry." }, 401);
  if (user.rank < FOUNDER_RANK) return c.json({ error: "Only the CEO or COO can do this." }, 403);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  const avoid = Array.isArray(body.avoid) ? body.avoid.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 80)) : [];
  const out = await draftWeek(Number(body.count) || 7, avoid);
  if (!out.ok) return c.json({ error: out.error }, 502);
  return c.json({ status: "ok", posts: out.posts });
});

export const POST = handle(app);
export const OPTIONS = handle(app);
