/**
 * Posts for the studio's Instagram page: writing a week of them, checking them, and publishing one.
 *
 * Two rules run through this file.
 *   A number in a post is never the model's. Every figure comes from FACTS below, each with the study it is
 *   from; the model may only point at a fact by id, and this file writes the figure and the source in.
 *   Nothing here decides to publish. The daily job (../app/api/cron/social-publish) publishes only posts a
 *   founder approved in the desktop app.
 *
 * Env for publishing: INSTAGRAM_ACCESS_TOKEN (an access token for the page's own professional account that
 * may publish to it: instagram_content_publish, or instagram_business_content_publish on the older setup)
 * and INSTAGRAM_USER_ID (that account's Instagram id, the number shown under its name in the Meta app).
 */

import { askAxon } from "./axon";

/** A figure a post may show, with where it is from. */
export interface Fact {
  id: string;
  /** The figure as shown large: "28%". */
  stat: string;
  /** What the figure is, as a phrase that follows it. */
  text: string;
  source: string;
}

/** Every figure a post may use. Add one only with a source that was opened and read. */
export const FACTS: Fact[] = [
  { id: "decide_5min", stat: "28%", text: "choose a local business in under five minutes", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "decide_30min", stat: "75%", text: "choose a local business in under thirty minutes", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "three_or_fewer", stat: "72%", text: "look at three businesses or fewer before deciding", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "mobile_start", stat: "73%", text: "of local searches start on a phone", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "clear_info", stat: "32%", text: "say clear, complete information decides who they contact", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "reviews_factor", stat: "30%", text: "say the best or the most reviews decide who they contact", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "clear_pricing", stat: "29%", text: "say clear pricing decides who they contact", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "site_after_reviews", stat: "54%", text: "open a business's website after reading good reviews", source: "BrightLocal, Local Consumer Review Survey, 2026" },
  { id: "google_used", stat: "71%", text: "use Google Search at some point when looking for a local business", source: "BrightLocal, Consumer Search Behavior, 2026" },
  { id: "wrong_info", stat: "62%", text: "would avoid a business after finding wrong information about it online", source: "BrightLocal, Local Business Discovery and Trust Report, 2023" },
  { id: "three_seconds", stat: "53%", text: "of mobile visitors leave a page that takes longer than three seconds to load", source: "Google/SOASTA research, 2017" },
];

/** One slide of a carousel. */
export type Slide =
  | { kind: "hook"; headline: string; sub?: string }
  | { kind: "stat"; stat: string; text: string; source: string }
  | { kind: "list"; headline: string; items: string[] }
  | { kind: "fix"; headline: string; body: string };

/** A post as written, before anyone has said yes to it. */
export interface DraftPost {
  title: string;
  slides: Slide[];
  caption: string;
}

/** A figure written out by hand: "40%", "40 percent", "9 out of 10", "3x". */
const FIGURE = /\d+\s?(%|percent|x\b)|\b\d+\s+(out of|in)\s+\d+/i;

/**
 * Text as it may be published: trimmed, bounded, and without the long dash the studio never writes.
 * @param v The value the model gave.
 * @param max The most characters kept.
 */
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s*[—–]\s*/g, ", ").replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Turns what the model wrote for one post into a post that may be shown, or refuses it.
 * A stat slide must name a fact from FACTS: its figure, wording and source are taken from there, never from
 * the model. Any other text that carries a figure of its own refuses the whole post.
 * @param raw One post as the model gave it.
 * @returns The post, or null when it breaks a rule.
 */
export function checkPost(raw: unknown): DraftPost | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const title = clean(r.title, 80);
  const caption = clean(r.caption, 600);
  const given = Array.isArray(r.slides) ? r.slides : [];
  if (!title || !caption || given.length < 4 || given.length > 6) return null;
  const slides: Slide[] = [];
  for (const g of given) {
    if (!g || typeof g !== "object") return null;
    const s = g as Record<string, unknown>;
    if (s.kind === "stat") {
      const fact = FACTS.find((f) => f.id === s.fact);
      if (!fact) return null;
      slides.push({ kind: "stat", stat: fact.stat, text: fact.text, source: fact.source });
    } else if (s.kind === "hook") {
      const headline = clean(s.headline, 90);
      if (!headline) return null;
      const sub = clean(s.sub, 110);
      slides.push(sub ? { kind: "hook", headline, sub } : { kind: "hook", headline });
    } else if (s.kind === "list") {
      const headline = clean(s.headline, 80);
      const items = (Array.isArray(s.items) ? s.items : []).map((i) => clean(i, 40)).filter(Boolean).slice(0, 4);
      if (!headline || items.length < 2) return null;
      slides.push({ kind: "list", headline, items });
    } else if (s.kind === "fix") {
      const headline = clean(s.headline, 90);
      const body = clean(s.body, 200);
      if (!headline || !body) return null;
      slides.push({ kind: "fix", headline, body });
    } else return null;
  }
  if (slides[0].kind !== "hook" || slides[slides.length - 1].kind !== "fix") return null;
  // The model's own words may not carry a figure: those come only from FACTS.
  const own = [title, caption, ...slides.flatMap((s) => (s.kind === "stat" ? [] : s.kind === "hook" ? [s.headline, s.sub ?? ""] : s.kind === "list" ? [s.headline, ...s.items] : [s.headline, s.body]))];
  if (own.some((t) => FIGURE.test(t))) return null;
  // A closing question, on a line of its own, gives a reader something to answer. A post without a usable one keeps its caption as written.
  const question = clean(r.question, 110);
  const asks = question.endsWith("?") && !FIGURE.test(question);
  return { title, slides, caption: asks ? `${caption}\n\n${question}` : caption };
}

/**
 * Writes a batch of posts for the page.
 * @param count How many to write, at most 7.
 * @param avoid Titles of posts already written, so the same problem is not written twice.
 * @returns The posts that passed checkPost; or why nothing could be written.
 */
export async function draftWeek(count: number, avoid: string[]): Promise<{ ok: true; posts: DraftPost[] } | { ok: false; error: string }> {
  const n = Math.min(Math.max(Math.round(count) || 7, 1), 7);
  const out = await askAxon(
    {
      maxTokens: 6000,
      keys: ["posts"],
      ask: [
        `Write ${n} Instagram carousel posts for a page that shows owners of small local businesses (landscapers, roofers, plumbers, dentists, cafes) why their website loses them customers. The writer is a developer who builds business websites.`,
        "Each post is ONE problem and ONE fix the owner could ask for today. Plain words. No jargon: say 'the lock in the address bar', not 'SSL'. Short sentences. Never a long dash. No hashtags. No emoji. Never name a real business.",
        "A post has 4 to 6 slides. The first is a hook, the last is a fix. Kinds of slide:",
        '  {"kind":"hook","headline":"<under 80 characters, blunt>","sub":"<optional, under 100>"}',
        '  {"kind":"stat","fact":"<the id of one entry in `facts`>"}  The figure and its source are filled in for you.',
        '  {"kind":"list","headline":"<under 70>","items":["<2 to 4 items, each under 36 characters>"]}',
        '  {"kind":"fix","headline":"<under 80>","body":"<under 180, what to do>"}',
        "You may not write any number with a percent sign, 'percent', 'x times' or 'N out of N' anywhere. The only figures in a post are stat slides, by id. A post needs no stat slide.",
        "`caption`: 2 to 3 sentences in the same voice, ending with: Message me \"check\" and I will look at your site.",
        "`question`: one short question the owner can answer in a few words about their own business, under 90 characters, ending with a question mark. It is put under the caption to start the comments. Not a yes or no question, and not about hiring anyone.",
        "`title`: a 3 to 6 word name for the post, not published.",
        "Do not repeat a problem from `already`. Make the posts different from each other.",
        'Shape: {"posts":[{"title":"","slides":[],"caption":"","question":""}]}',
      ].join("\n"),
    },
    JSON.stringify({ facts: FACTS.map((f) => ({ id: f.id, says: `${f.stat} ${f.text}` })), already: avoid.slice(0, 60) }),
  );
  if (!out.ok) return { ok: false, error: out.error };
  const posts = (Array.isArray(out.result.posts) ? out.result.posts : []).map(checkPost).filter((p): p is DraftPost => p !== null).slice(0, n);
  if (posts.length === 0) return { ok: false, error: "Nothing that was written passed the checks. Try again." };
  return { ok: true, posts };
}

/**
 * Where Instagram's API is for a token. Meta issues two kinds: one that starts "IG", from the older
 * Instagram-login setup, answered at graph.instagram.com; and one that starts "EAA", from the Facebook and
 * Unified login setups that new apps get, answered at graph.facebook.com. The calls are the same on both.
 * @param token The access token.
 */
export const graphFor = (token: string) => `https://graph.${token.startsWith("IG") ? "instagram" : "facebook"}.com/v25.0`;

/**
 * One call to Instagram.
 * @param method GET or POST.
 * @param path The path after the version, starting with a slash.
 * @param token The access token.
 * @param body The JSON body, for a POST.
 * @returns What came back as JSON, and whether Instagram accepted it.
 */
async function ig(method: "GET" | "POST", path: string, token: string, body?: Record<string, unknown>): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  try {
    const res = await fetch(`${graphFor(token)}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const json = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    return { ok: res.ok, json };
  } catch (e) {
    return { ok: false, json: { error: { message: e instanceof Error ? e.message : "Instagram could not be reached." } } };
  }
}

/**
 * Why Instagram refused, in its own words.
 * @param json What it answered.
 */
const reason = (json: Record<string, unknown>) => String((json.error as { message?: string } | undefined)?.message ?? "Instagram refused without saying why.").slice(0, 300);

/**
 * Waits until Instagram has finished taking a container's pictures in, for about half a minute.
 * @param container The container's id.
 * @param token The access token.
 * @param waitMs How long to wait between checks.
 * @returns Nothing when it is ready; otherwise why it is not.
 */
async function ready(container: string, token: string, waitMs: number): Promise<string | null> {
  for (let tries = 0; tries < 6; tries++) {
    const status = await ig("GET", `/${container}?fields=status_code`, token);
    const code = String(status.json.status_code ?? "");
    if (code === "FINISHED" || code === "PUBLISHED") return null;
    if (code === "ERROR" || code === "EXPIRED") return `Instagram could not take the pictures in (${code.toLowerCase()}).`;
    if (tries < 5) await new Promise((r) => setTimeout(r, waitMs));
  }
  return "Instagram was still taking the pictures in after half a minute. It will be tried again tomorrow.";
}

/**
 * Publishes one post to the page: a carousel of its pictures, or a single picture when there is one.
 * Instagram fetches each picture from its address, so every address must be public and a JPEG.
 * @param images The pictures' public addresses, in order. 1 to 10.
 * @param caption The words under the post.
 * @param waitMs How long to wait between checks that Instagram has finished taking the pictures in.
 * @returns Instagram's id for the post; or why it did not go out. Nothing is retried.
 */
export async function publishPost(images: string[], caption: string, waitMs = 5000): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const token = process.env.INSTAGRAM_ACCESS_TOKEN;
  const user = process.env.INSTAGRAM_USER_ID;
  if (!token || !user) return { ok: false, error: "INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_USER_ID are not set on the website." };
  if (images.length < 1 || images.length > 10) return { ok: false, error: "A post needs 1 to 10 pictures." };
  if (images.some((u) => !/^https:\/\//.test(u))) return { ok: false, error: "Every picture needs a public https address." };

  let container: string;
  if (images.length === 1) {
    const one = await ig("POST", `/${user}/media`, token, { image_url: images[0], caption });
    if (!one.ok || !one.json.id) return { ok: false, error: reason(one.json) };
    container = String(one.json.id);
  } else {
    const children: string[] = [];
    for (const image_url of images) {
      const item = await ig("POST", `/${user}/media`, token, { image_url, is_carousel_item: true });
      if (!item.ok || !item.json.id) return { ok: false, error: reason(item.json) };
      children.push(String(item.json.id));
    }
    const whole = await ig("POST", `/${user}/media`, token, { media_type: "CAROUSEL", children: children.join(","), caption });
    if (!whole.ok || !whole.json.id) return { ok: false, error: reason(whole.json) };
    container = String(whole.json.id);
  }

  const waited = await ready(container, token, waitMs);
  if (waited) return { ok: false, error: waited };

  const done = await ig("POST", `/${user}/media_publish`, token, { creation_id: container });
  if (!done.ok || !done.json.id) return { ok: false, error: reason(done.json) };
  return { ok: true, id: String(done.json.id) };
}

/** Which Instagram page a post belongs to: the studio's page, or the clips page. Each has its own keys. */
export type Account = "atlas" | "clips";

/**
 * The Instagram keys for a page.
 * @param account The page.
 * @returns Its access token and user id as set on the website (either may be missing), and the names of the two settings, for messages.
 */
export function keysFor(account: Account): { token?: string; user?: string; names: string } {
  return account === "clips"
    ? { token: process.env.INSTAGRAM_CLIPS_ACCESS_TOKEN, user: process.env.INSTAGRAM_CLIPS_USER_ID, names: "INSTAGRAM_CLIPS_ACCESS_TOKEN and INSTAGRAM_CLIPS_USER_ID" }
    : { token: process.env.INSTAGRAM_ACCESS_TOKEN, user: process.env.INSTAGRAM_USER_ID, names: "INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_USER_ID" };
}

/**
 * Moves one video toward being a published reel. Instagram takes a video in slowly, often longer than one
 * request may run, so this is done in steps: the first call hands the video over and gets a container, and
 * later calls ask whether it is ready and publish it when it is.
 * @param videoUrl The video's public https address. An MP4.
 * @param caption The words under the reel.
 * @param container The container from an earlier call, or null on the first.
 * @param account Which page it goes on.
 * @returns published with Instagram's id; processing with the container to pass next time; waiting when the page's keys are not set; or failed with the reason.
 */
export async function publishReel(
  videoUrl: string,
  caption: string,
  container: string | null,
  account: Account,
): Promise<{ state: "published"; id: string } | { state: "processing"; container: string } | { state: "waiting"; error: string } | { state: "failed"; error: string }> {
  const { token, user, names } = keysFor(account);
  if (!token || !user) return { state: "waiting", error: `${names} are not set on the website.` };
  let id = container;
  if (!id) {
    if (!/^https:\/\//.test(videoUrl)) return { state: "failed", error: "The video needs a public https address." };
    const made = await ig("POST", `/${user}/media`, token, { media_type: "REELS", video_url: videoUrl, caption, share_to_feed: true });
    if (!made.ok || !made.json.id) return { state: "failed", error: reason(made.json) };
    id = String(made.json.id);
  }
  const status = await ig("GET", `/${id}?fields=status_code`, token);
  const code = String(status.json.status_code ?? "");
  if (code === "ERROR" || code === "EXPIRED") return { state: "failed", error: `Instagram could not take the video in (${code.toLowerCase()}).` };
  if (code !== "FINISHED" && code !== "PUBLISHED") return { state: "processing", container: id };
  const done = await ig("POST", `/${user}/media_publish`, token, { creation_id: id });
  if (!done.ok || !done.json.id) return { state: "failed", error: reason(done.json) };
  return { state: "published", id: String(done.json.id) };
}

/** What Instagram reports about one published post. A number is absent when Instagram did not give it. */
export interface PostInsights {
  /** Accounts that saw it. */
  reach?: number;
  /** Times it was shown. */
  views?: number;
  /** Times it was saved. */
  saved?: number;
  /** Times it was sent to someone. */
  shares?: number;
  likes?: number;
  comments?: number;
  /** Accounts that followed the page from this post. */
  follows?: number;
  /** Visits to the profile from this post. */
  profile_visits?: number;
}

/** Everything asked for. Instagram refuses the whole request when one name is not offered for a post, so there is a shorter list to fall back on. */
const METRICS = ["reach", "views", "saved", "shares", "likes", "comments", "follows", "profile_visits"] as const;
const CORE_METRICS = ["reach", "saved", "shares", "likes", "comments"] as const;

/**
 * Reads the numbers out of Instagram's insights answer. Anything that is not one of the known names, or
 * has no number, is left out, so a missing figure is never shown as zero.
 * @param json What Instagram answered: { data: [{ name, values: [{ value }], total_value: { value } }] }.
 */
export function parseInsights(json: Record<string, unknown>): PostInsights {
  const out: PostInsights = {};
  for (const row of Array.isArray(json.data) ? (json.data as Record<string, unknown>[]) : []) {
    const name = String(row?.name ?? "") as (typeof METRICS)[number];
    if (!METRICS.includes(name)) continue;
    const first = (Array.isArray(row.values) ? (row.values as { value?: unknown }[])[0]?.value : undefined) ?? (row.total_value as { value?: unknown } | undefined)?.value;
    if (typeof first === "number" && Number.isFinite(first)) out[name] = first;
  }
  return out;
}

/**
 * Asks Instagram how one published post has done.
 * @param mediaId Instagram's id for the post.
 * @param account Which page the post is on, which decides whose keys are used.
 * @returns The numbers; or why Instagram would not give them.
 */
export async function readInsights(mediaId: string, account: Account = "atlas"): Promise<{ ok: true; insights: PostInsights } | { ok: false; error: string }> {
  const { token, names } = keysFor(account);
  if (!token) return { ok: false, error: `${names} are not set on the website.` };
  let got = await ig("GET", `/${mediaId}/insights?metric=${METRICS.join(",")}`, token);
  if (!got.ok) {
    const first = reason(got.json);
    got = await ig("GET", `/${mediaId}/insights?metric=${CORE_METRICS.join(",")}`, token);
    if (!got.ok) return { ok: false, error: first };
  }
  return { ok: true, insights: parseInsights(got.json) };
}

/** The public bucket the desktop app keeps slide and story pictures in. */
const BUCKET = "chat-images";

/**
 * Where a post's story picture is kept, if the app made one when the post was approved.
 * @param postId The post.
 */
export const storyAddress = (postId: string) => `${(process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "")}/storage/v1/object/public/${BUCKET}/social/${postId}/story.jpg`;

/**
 * Puts a post's story picture on the page's story, so followers see there is a new post. The story lasts a
 * day. Instagram's publishing route cannot add a link or a sticker to it, so it is a plain picture.
 * @param postId The post whose story picture to use.
 * @param waitMs How long to wait between checks that Instagram has finished taking the picture in.
 * @returns "published"; "none" when the post has no story picture (it was approved before stories existed); or why it did not go out.
 */
export async function publishStory(postId: string, waitMs = 5000): Promise<{ story: "published" | "none" } | { story: "failed"; error: string }> {
  const token = process.env.INSTAGRAM_ACCESS_TOKEN;
  const user = process.env.INSTAGRAM_USER_ID;
  if (!token || !user) return { story: "failed", error: "INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_USER_ID are not set on the website." };
  const image_url = storyAddress(postId);
  const there = await fetch(image_url, { method: "HEAD" }).then((r) => r.ok).catch(() => false);
  if (!there) return { story: "none" };
  const made = await ig("POST", `/${user}/media`, token, { image_url, media_type: "STORIES" });
  if (!made.ok || !made.json.id) return { story: "failed", error: reason(made.json) };
  const waited = await ready(String(made.json.id), token, waitMs);
  if (waited) return { story: "failed", error: waited };
  const done = await ig("POST", `/${user}/media_publish`, token, { creation_id: String(made.json.id) });
  if (!done.ok || !done.json.id) return { story: "failed", error: reason(done.json) };
  return { story: "published" };
}
