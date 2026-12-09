/**
 * socialInsights.ts: reading back how the page's published posts have done, and keeping the numbers on
 * each post's row so the desktop app can show them. Used by the daily job and by the app's "Read the
 * numbers now" button.
 *
 * Needs in the database: migrations/social_02.sql (in the desktop repo), which adds the three columns
 * written here. Until it is run, nothing is saved and the answer says so.
 */
import { db } from "../app/api/stripe/shared";
import { readInsights } from "./social";
import { accountOf, type PostRow } from "./socialPublish";

/** How far back a post's numbers are still refreshed. Older posts keep what was last read. */
const DAYS = 60;
/** The most posts one refresh reads. */
const LIMIT = 40;

export interface InsightsRun {
  /** Posts whose numbers were read and saved. */
  read: number;
  /** Posts Instagram would not give numbers for. */
  failed: number;
  /** Why nothing could be saved, or the first reason Instagram gave. */
  error?: string;
}

/**
 * Reads the numbers for every post published in the last two months and saves them on the post.
 * A post Instagram refuses keeps its last numbers and gets the reason.
 * @param now The current moment.
 * @returns How many were read, how many were refused, and the first reason if any.
 */
export async function refreshInsights(now = new Date()): Promise<InsightsRun> {
  const since = new Date(now.getTime() - DAYS * 86_400_000).toISOString();
  let posts: (PostRow & { ig_media_id: string })[];
  try {
    posts = await db("GET", `social_posts?select=*&status=eq.published&ig_media_id=not.is.null&published_at=gte.${encodeURIComponent(since)}&order=published_at.desc&limit=${LIMIT}`);
  } catch (e) {
    return { read: 0, failed: 0, error: e instanceof Error ? e.message : "The published posts could not be read." };
  }
  const run: InsightsRun = { read: 0, failed: 0 };
  // A few at a time, so forty posts do not mean forty calls at once.
  for (let i = 0; i < posts.length; i += 5) {
    await Promise.all(
      posts.slice(i, i + 5).map(async (post) => {
        const got = await readInsights(post.ig_media_id, accountOf(post));
        const at = now.toISOString();
        try {
          if (got.ok) {
            await db("PATCH", `social_posts?id=eq.${post.id}`, { insights: got.insights, insights_at: at, insights_error: null });
            run.read++;
          } else {
            await db("PATCH", `social_posts?id=eq.${post.id}`, { insights_error: got.error });
            run.failed++;
            run.error ??= got.error;
          }
        } catch {
          run.failed++;
          run.error ??= "The numbers could not be saved. Run migrations/social_02.sql, which adds the columns for them.";
        }
      }),
    );
  }
  return run;
}

/**
 * The opening lines of the studio's posts that readers kept most: saved or sent to someone. The writer is
 * shown them, so each batch learns from the last. A post nobody saved or shared is not among them.
 * @param most How many to give back at most.
 * @returns The opening lines, best first. Empty when there are no numbers yet, or they could not be read.
 */
export async function bestHooks(most = 5): Promise<string[]> {
  try {
    const posts = await db<PostRow & { slides?: { headline?: unknown }[]; insights?: { saved?: number; shares?: number } | null }>("GET", "social_posts?select=*&status=eq.published&insights=not.is.null&order=published_at.desc&limit=40");
    const kept = (p: (typeof posts)[number]) => (p.insights?.saved ?? 0) + (p.insights?.shares ?? 0);
    return posts
      .filter((p) => accountOf(p) === "atlas" && kept(p) > 0 && typeof p.slides?.[0]?.headline === "string")
      .sort((a, b) => kept(b) - kept(a))
      .slice(0, most)
      .map((p) => String(p.slides?.[0]?.headline));
  } catch {
    return [];
  }
}
