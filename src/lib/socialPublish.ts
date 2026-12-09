/**
 * socialPublish.ts: carrying one approved reel toward being published, and recording where it stands.
 * Used by the daily job and by the app's "Post it now". Carousels are published in one go by publishPost
 * (./social.ts); a reel takes several calls, so its steps and its row are kept together here.
 *
 * Needs in the database: migrations/social_03.sql (in the desktop repo).
 */
import { db } from "../app/api/stripe/shared";
import { publishReel, type Account } from "./social";

/** A row of social_posts as far as publishing needs it. Fields from social_03.sql are absent until it is run. */
export interface PostRow {
  id: string;
  title: string;
  caption: string;
  images: string[] | null;
  status: string;
  format?: string | null;
  account?: string | null;
  video_url?: string | null;
  ig_container_id?: string | null;
}

/**
 * Whether a post is a reel.
 * @param post The row.
 */
export const isReel = (post: PostRow) => post.format === "reel";

/**
 * Which page a post goes on.
 * @param post The row.
 */
export const accountOf = (post: PostRow): Account => (post.account === "clips" ? "clips" : "atlas");

/**
 * Takes one approved reel a step further and saves the outcome on its row.
 * @param post The reel. It must be approved.
 * @param now The current moment.
 * @returns published; processing with the container (Instagram is still taking the video in, ask again later); waiting (the page's keys are not set, nothing changed); or failed with the reason.
 */
export async function stepReel(post: PostRow, now = new Date()): Promise<{ status: "published" } | { status: "processing"; container: string } | { status: "waiting" | "failed"; detail: string }> {
  const at = now.toISOString();
  const out = await publishReel(post.video_url ?? "", post.caption, post.ig_container_id ?? null, accountOf(post));
  if (out.state === "waiting") return { status: "waiting", detail: out.error };
  if (out.state === "processing") {
    await db("PATCH", `social_posts?id=eq.${post.id}`, { ig_container_id: out.container, updated_at: at });
    return { status: "processing", container: out.container };
  }
  if (out.state === "failed") {
    await db("PATCH", `social_posts?id=eq.${post.id}`, { status: "failed", error: out.error, ig_container_id: null, updated_at: at });
    return { status: "failed", detail: out.error };
  }
  await db("PATCH", `social_posts?id=eq.${post.id}`, { status: "published", published_at: at, publish_at: at, ig_media_id: out.id, error: null, ig_container_id: null, updated_at: at });
  return { status: "published" };
}

/**
 * Takes a reel as far as it will go within one run: hands the video over, then asks a few times whether
 * Instagram has finished with it, so that most reels are published by the same run that started them.
 * @param post The reel. It must be approved.
 * @param waitMs How long to wait between asks.
 * @param asks How many times to ask before leaving it for the next run.
 * @returns What stepReel returns for the last step taken.
 */
export async function runReel(post: PostRow, waitMs = 8000, asks = 4): Promise<Awaited<ReturnType<typeof stepReel>>> {
  let row = post;
  let out = await stepReel(row);
  for (let i = 0; i < asks && out.status === "processing"; i++) {
    await new Promise((r) => setTimeout(r, waitMs));
    row = { ...row, ig_container_id: out.container };
    out = await stepReel(row);
  }
  return out;
}

/**
 * How many approved clips are still waiting to go out on the clips page.
 * @returns The count, or null when it could not be read.
 */
export async function clipsLeft(): Promise<number | null> {
  try {
    return (await db("GET", "social_posts?select=id&account=eq.clips&status=eq.approved&limit=200")).length;
  } catch {
    return null;
  }
}
