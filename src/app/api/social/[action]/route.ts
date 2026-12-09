/**
 * POST /api/social/draft
 *
 * Writes a batch of posts for the studio's Instagram page and hands them back: the first reading. Saves
 * nothing and publishes nothing. The writer is shown the opening lines of the posts readers kept most.
 *   Body: { count?: number, avoid?: string[] }   avoid = titles already written
 *   200 { status: "ok", posts: [{ title, slides, caption }] }
 *
 * POST /api/social/review
 *
 * The second reading of a batch, which the app asks for before it queues the posts by itself: each post is
 * checked again, one that should not go out is dropped, and a weak one is rewritten. Saves nothing. It is
 * a request of its own because two readings do not fit in the time one request may run.
 *   Body: { posts: [{ title, slides, caption }] }   at most 7
 *   200 { status: "ok", posts: [...], review: [{ title, verdict: "kept" | "improved" | "dropped", why }] }
 *   502 { error } when the reading could not be done. The app still has the first drafts.
 *
 * It costs money, so it needs both the desktop app's signed request (../../email/signedRequest.ts) and, in
 * `x-user-token`, the Supabase token of a signed-in CEO or COO.
 *
 * POST /api/social/publish
 *
 * Publishes one approved post to Instagram now, instead of waiting for its day. The post must already be
 * approved in the app, which is the yes; this only moves the time up. Same two checks as above.
 *   Body: { id }
 *   200 { status: "ok", story: "published" | "none" | "failed", storyError? }
 *   200 { status: "processing" } for a reel Instagram is still taking in: call again in a few seconds
 *   502 { error } with Instagram's reason, and the post is marked failed
 * The post is also put on the page's story when the app made a story picture for it.
 *
 * POST /api/social/insights
 *
 * Reads back from Instagram how the published posts have done and saves the numbers on each post, the same
 * work the daily job does, for when a founder wants them now. Same two checks as above.
 *   200 { status: "ok", read, failed, error? }
 *
 * Env: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE, EMAIL_HMAC_SECRET, INSTAGRAM_ACCESS_TOKEN.
 */

import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { readSignedBody } from "../../email/signedRequest";
import { FOUNDER_RANK, userFromToken } from "../../../../lib/appAuth";
import { db } from "../../stripe/shared";
import { diagnoseKeys, draftWeek, publishPost, publishStory, reviewPosts } from "../../../../lib/social";
import { bestHooks, refreshInsights } from "../../../../lib/socialInsights";
import { isReel, stepReel, type PostRow } from "../../../../lib/socialPublish";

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
  const out = await draftWeek(Number(body.count) || 7, avoid, await bestHooks());
  if (!out.ok) return c.json({ error: out.error }, 502);
  return c.json({ status: "ok", posts: out.posts });
});

app.post("/review", async (c) => {
  const raw = await readSignedBody(c);
  const user = await userFromToken(c.req.header("x-user-token")?.trim());
  if (!user) return c.json({ error: "Sign in to the app again, then retry." }, 401);
  if (user.rank < FOUNDER_RANK) return c.json({ error: "Only the CEO or COO can do this." }, 403);
  let given: unknown[];
  try {
    const posts = (JSON.parse(raw) as { posts?: unknown }).posts;
    given = Array.isArray(posts) ? posts : [];
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  if (given.length === 0) return c.json({ error: "Which posts?" }, 400);
  const out = await reviewPosts(given);
  if (!out.ok) return c.json({ error: out.error }, 502);
  return c.json({ status: "ok", posts: out.posts, review: out.review });
});

app.post("/publish", async (c) => {
  const raw = await readSignedBody(c);
  const user = await userFromToken(c.req.header("x-user-token")?.trim());
  if (!user) return c.json({ error: "Sign in to the app again, then retry." }, 401);
  if (user.rank < FOUNDER_RANK) return c.json({ error: "Only the CEO or COO can do this." }, 403);
  let id = "";
  try {
    id = String((JSON.parse(raw) as { id?: unknown }).id ?? "");
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: "Which post?" }, 400);
  const [post] = await db<PostRow>("GET", `social_posts?select=*&id=eq.${id}`);
  if (!post) return c.json({ error: "That post is not there any more." }, 404);
  if (post.status !== "approved") return c.json({ error: "Only an approved post can be published. Approve it first." }, 409);
  // A reel takes Instagram a while. The app calls this again every few seconds until it says published.
  if (isReel(post)) {
    const step = await stepReel(post);
    if (step.status === "failed") return c.json({ error: step.detail }, 502);
    if (step.status === "waiting") return c.json({ error: step.detail }, 503);
    return c.json({ status: step.status === "published" ? "ok" : "processing", story: "none" });
  }
  const out = await publishPost(post.images ?? [], post.caption);
  const now = new Date().toISOString();
  if (!out.ok) {
    await db("PATCH", `social_posts?id=eq.${id}`, { status: "failed", error: out.error, updated_at: now });
    return c.json({ error: out.error }, 502);
  }
  await db("PATCH", `social_posts?id=eq.${id}`, { status: "published", published_at: now, publish_at: now, ig_media_id: out.id, error: null, updated_at: now });
  const story = await publishStory(id);
  return c.json({ status: "ok", story: story.story, storyError: story.story === "failed" ? story.error : undefined });
});

app.post("/insights", async (c) => {
  await readSignedBody(c);
  const user = await userFromToken(c.req.header("x-user-token")?.trim());
  if (!user) return c.json({ error: "Sign in to the app again, then retry." }, 401);
  if (user.rank < FOUNDER_RANK) return c.json({ error: "Only the CEO or COO can do this." }, 403);
  if (!process.env.INSTAGRAM_ACCESS_TOKEN) return c.json({ error: "INSTAGRAM_ACCESS_TOKEN is not set on the website." }, 503);
  const run = await refreshInsights();
  // When nothing could be read, say whether each page's token can even see its own account.
  if (run.failed && !run.read) run.error = `${run.error ?? ""} ${await diagnoseKeys()}`.trim();
  return c.json({ status: "ok", ...run });
});

export const POST = handle(app);
export const OPTIONS = handle(app);
