/**
 * GET /api/cron/social-publish
 *
 * Vercel Cron target, twice a day (see vercel.json): 17:00 UTC here, and 02:00 UTC through ../social-publish-evening. Publishes to the studio's Instagram page the posts a
 * founder approved in the Takeover desktop app whose time has come: at most two a run, oldest first. A post
 * that goes out is marked published with Instagram's id; one that does not is marked failed with the
 * reason, and is not tried again until someone approves it again. Until the Instagram keys are set, approved
 * posts are left as they are.
 *
 * Nothing is written or chosen here. This job only carries out a yes that was already given.
 *
 * A reel (a clip for the clips page) goes out in steps over more than one run: the video is handed to
 * Instagram, and published on a later run once Instagram has taken it in.
 *
 * A post that goes out is also put on the page's story, when the app made a story picture for it.
 *
 * After publishing it reads back how the posts of the last two months have done (reach, saves, shares and
 * the rest) and keeps the numbers on each post, so the app can show them.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends.
 * Query: ?dry=1 lists what would go out and changes nothing.
 *
 * Needs in the database: migrations/social_01.sql, and social_02.sql for the numbers (in the desktop repo).
 * Env: CRON_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE, INSTAGRAM_ACCESS_TOKEN, INSTAGRAM_USER_ID.
 */

import { timingSafeEqual } from "node:crypto";
import { db } from "../../stripe/shared";
import { countOf, recordJob } from "../../../../lib/jobRuns";
import { publishPost, publishStory } from "../../../../lib/social";
import { refreshInsights } from "../../../../lib/socialInsights";
import { accountOf, clipsLeft, isReel, runReel, type PostRow } from "../../../../lib/socialPublish";
import { pushToPhones } from "../../../../lib/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** How long to wait between asks while Instagram takes a reel in. Tests set it to nothing. */
const REEL_WAIT_MS = Number(process.env.REEL_WAIT_MS ?? 8000);

/** The most posts one run publishes, so a backlog never floods the page. */
const PER_RUN = 2;

/**
 * Whether the request carries the cron secret.
 * @param req The request.
 */
function authorized(req: Request): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return false;
  const got = m[1].trim();
  if (got.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  } catch {
    return false;
  }
}


export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  let due: PostRow[];
  try {
    due = await db<PostRow>("GET", `social_posts?select=*&status=eq.approved&publish_at=lte.${encodeURIComponent(new Date().toISOString())}&order=publish_at.asc&limit=${PER_RUN}`);
  } catch (e) {
    // Most likely the table is not there yet.
    return Response.json({ error: e instanceof Error ? e.message : "The posts could not be read." }, { status: 500 });
  }
  if (dry) return Response.json({ dry: true, due: due.map((d) => d.title) });
  // Without the keys nothing can go out. The posts stay approved, so they go out once the keys are set.
  if (due.some((d) => !isReel(d)) && (!process.env.INSTAGRAM_ACCESS_TOKEN || !process.env.INSTAGRAM_USER_ID)) {
    await recordJob("social-publish", false, "INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_USER_ID are not set on the website");
    return Response.json({ waiting: "INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_USER_ID are not set on the website. The approved posts are kept.", due: due.map((d) => d.title) });
  }

  const results: { title: string; status: "published" | "failed" | "processing" | "waiting"; detail?: string; story?: string }[] = [];
  let stories = 0;
  let clipsOut = 0;
  for (const post of due) {
    // A reel goes out in steps over more than one run, because Instagram takes a video in slowly.
    if (isReel(post)) {
      const step = await runReel(post, REEL_WAIT_MS);
      results.push({ title: post.title, status: step.status, detail: "detail" in step ? step.detail : undefined });
      if (step.status === "published" && accountOf(post) === "clips") clipsOut++;
      continue;
    }
    const out = await publishPost(post.images ?? [], post.caption);
    if (out.ok) {
      await db("PATCH", `social_posts?id=eq.${post.id}`, { status: "published", published_at: new Date().toISOString(), ig_media_id: out.id, error: null, updated_at: new Date().toISOString() });
      // The story is an extra. A post that is out stays out whatever happens to its story.
      const story = await publishStory(post.id);
      if (story.story === "published") stories++;
      results.push({ title: post.title, status: "published", story: story.story === "failed" ? `failed: ${story.error}` : story.story });
    } else {
      await db("PATCH", `social_posts?id=eq.${post.id}`, { status: "failed", error: out.error, updated_at: new Date().toISOString() });
      results.push({ title: post.title, status: "failed", detail: out.error });
    }
  }
  const failed = results.filter((r) => r.status === "failed").length;
  const sent = results.filter((r) => r.status === "published").length;
  const pending = results.filter((r) => r.status === "processing").length;
  // When the run that just posted a clip leaves none waiting, say so once: it is time to cut more.
  if (clipsOut > 0 && (await clipsLeft()) === 0) {
    await pushToPhones({ title: "The Quick Cut has no clips left", body: "The last approved clip just went out. Cut more, or pick the next campaign.", url: "/app", tag: "clips-empty" });
  }
  const insights = process.env.INSTAGRAM_ACCESS_TOKEN ? await refreshInsights() : { read: 0, failed: 0 };
  const numbers = insights.read || insights.failed ? `. Numbers read for ${countOf(insights.read, "post")}${insights.failed ? `, not for ${insights.failed}: ${insights.error}` : ""}` : "";
  await recordJob("social-publish", failed === 0, `${failed ? `${countOf(failed, "post")} did not go out, ${sent} published` : sent ? `${countOf(sent, "post")} published${stories ? `, ${countOf(stories, "story")} too` : ""}` : "Nothing to publish"}${pending ? `, ${countOf(pending, "reel")} still being taken in by Instagram` : ""}${numbers}`);
  return Response.json({ results, insights });
}
