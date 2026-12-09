/**
 * social.test.ts. Posts for the studio's Instagram page.
 *
 *   bun test
 *
 * The model, the database and Instagram are replaced by one fake `fetch`. What is checked: that a figure in
 * a post can only come from the list of sourced facts, who may ask for a batch, and that the daily job
 * publishes only approved posts whose time has come and records what happened.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";

process.env.EMAIL_HMAC_SECRET = "x".repeat(40);
process.env.CRON_SECRET = "c".repeat(32);
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.ANTHROPIC_API_KEY = "sk-ant-fake";

type Json = Record<string, unknown>;
type Call = { method: string; url: string; body: Json | null };

const world = {
  calls: [] as Call[],
  modelText: "",
  rank: 99 as number | null,
  /** Approved posts whose time has come. */
  due: [] as Json[],
  /** When set, Instagram refuses the step whose path contains this. */
  igFailAt: "" as string,
  /** What Instagram says about a container's status. */
  igStatus: "FINISHED",
  /** Posts already on the page, as the insights refresh reads them. */
  published: [] as Json[],
  /** What Instagram answers when asked for a post's numbers; null refuses. */
  insights: null as Json | null,
  /** Whether the app saved a story picture for the post. */
  story: false,
  /** The post "publish now" finds by id. */
  one: null as Json | null,
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init.method ?? "GET";
  let body: Json | null = null;
  try {
    body = init.body ? (JSON.parse(String(init.body)) as Json) : null;
  } catch {
    /* not JSON */
  }
  world.calls.push({ method, url, body });
  if (url.startsWith("https://db.example/storage/v1/object/public/")) return new Response(null, { status: world.story ? 200 : 404 });
  if (url.startsWith("https://db.example/auth/v1/user")) return world.rank === null ? json({}, 401) : json({ id: "22222222-2222-4222-8222-222222222222" });
  if (url.startsWith("https://db.example/rest/v1/employee")) return json([{ username: "ali", role: "x", role_rank: world.rank }]);
  if (method === "GET" && url.startsWith("https://db.example/rest/v1/social_posts") && url.includes("status=eq.published")) return json(world.published);
  if (method === "GET" && url.startsWith("https://db.example/rest/v1/social_posts") && url.includes("select=*&id=eq.")) return json(world.one ? [world.one] : []);
  if (method === "GET" && url.startsWith("https://db.example/rest/v1/social_posts")) return json(world.due);
  if (url.startsWith("https://db.example/rest/v1/")) return json([{}], 201);
  if (url.includes("api.anthropic.com")) return json({ content: [{ type: "text", text: world.modelText }], stop_reason: "end_turn" });
  if (url.startsWith("https://graph.facebook.com/") || url.startsWith("https://graph.instagram.com/")) {
    if (world.igFailAt && url.includes(world.igFailAt)) return json({ error: { message: "The image could not be fetched." } }, 400);
    if (url.includes("/insights")) return world.insights ? json(world.insights) : json({ error: { message: "This token cannot read insights." } }, 400);
    if (url.includes("status_code")) return json({ status_code: world.igStatus });
    if (url.endsWith("/media_publish")) return json({ id: "ig_post_1" });
    return json({ id: `c${world.calls.filter((c) => c.url.endsWith("/media")).length}` });
  }
  return new Response("not found", { status: 404 });
};

let draftRoute: { POST: (r: Request) => Promise<Response> };
let cronRoute: { GET: (r: Request) => Promise<Response> };
let lib: typeof import("../src/lib/social");
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  draftRoute = await import("../src/app/api/social/[action]/route");
  cronRoute = await import("../src/app/api/cron/social-publish/route");
  lib = await import("../src/lib/social");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], modelText: "", rank: 99, due: [], igFailAt: "", igStatus: "FINISHED", published: [], insights: null, one: null, story: false });
  process.env.INSTAGRAM_ACCESS_TOKEN = "EAAfake";
  process.env.INSTAGRAM_USER_ID = "777";
});

const GOOD = {
  title: "They pick in five minutes",
  slides: [
    { kind: "hook", headline: "Your next customer decides fast.", sub: "Your site gets one screen." },
    { kind: "stat", fact: "decide_5min" },
    { kind: "list", headline: "The first screen answers three things", items: ["What you do", "Where you work", "How to reach you"] },
    { kind: "fix", headline: "Put them at the top", body: "Phone number, service area and hours on the first screen. Not in the footer." },
  ],
  caption: 'Most people call one of the first few they see. Message me "check" and I will look at your site.',
};

/**
 * Asks for a batch the way the desktop app does.
 * @param body The JSON body.
 * @param token The sign-in token, or null to send none.
 */
const asFounder = async (body: unknown, token: string | null = "t") => {
  const raw = JSON.stringify(body);
  const timestamp = new Date().toISOString();
  const sig = createHmac("sha256", process.env.EMAIL_HMAC_SECRET!).update(`${timestamp}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
  const r = await draftRoute.POST(new Request("http://site/api/social/draft", { method: "POST", headers: { authorization: `Bearer ${sig}`, timestamp, "content-type": "application/json", ...(token ? { "x-user-token": token } : {}) }, body: raw }));
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
};
/**
 * Asks for the numbers now, the way the desktop app does.
 * @param token The sign-in token, or null to send none.
 */
const numbersNow = async (token: string | null = "t") => {
  const raw = "{}";
  const timestamp = new Date().toISOString();
  const sig = createHmac("sha256", process.env.EMAIL_HMAC_SECRET!).update(`${timestamp}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
  const r = await draftRoute.POST(new Request("http://site/api/social/insights", { method: "POST", headers: { authorization: `Bearer ${sig}`, timestamp, "content-type": "application/json", ...(token ? { "x-user-token": token } : {}) }, body: raw }));
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
};
/** Runs the daily job with the cron secret. */
const cron = async (query = "", secret = process.env.CRON_SECRET!) => {
  const r = await cronRoute.GET(new Request(`http://site/api/cron/social-publish${query}`, { headers: { authorization: `Bearer ${secret}` } }));
  return { status: r.status, body: (await r.json()) as { results?: Json[]; due?: string[]; error?: string } };
};
const toInstagram = () => world.calls.filter((c) => /^https:\/\/graph\.(facebook|instagram)\.com\//.test(c.url));
const patches = () => world.calls.filter((c) => c.method === "PATCH" && c.url.includes("/social_posts"));

describe("a figure in a post", () => {
  test("comes from the list of facts, with its source, whatever the model wrote beside it", () => {
    const post = lib.checkPost({ ...GOOD, slides: [GOOD.slides[0], { kind: "stat", fact: "decide_5min", stat: "99%", text: "made up", source: "nowhere" }, GOOD.slides[2], GOOD.slides[3]] });
    expect(post?.slides[1]).toEqual({ kind: "stat", stat: "28%", text: "choose a local business in under five minutes", source: "BrightLocal, Consumer Search Behavior, 2026" });
  });
  test("a stat slide that names no known fact refuses the post", () => {
    expect(lib.checkPost({ ...GOOD, slides: [GOOD.slides[0], { kind: "stat", fact: "invented" }, GOOD.slides[2], GOOD.slides[3]] })).toBeNull();
  });
  test("a figure written into the words refuses the post", () => {
    expect(lib.checkPost({ ...GOOD, caption: "88% of owners never check. Message me." })).toBeNull();
    expect(lib.checkPost({ ...GOOD, slides: [{ kind: "hook", headline: "9 out of 10 sites fail this" }, ...GOOD.slides.slice(1)] })).toBeNull();
  });
  test("a post must open with a hook and close with a fix, and long dashes are taken out", () => {
    expect(lib.checkPost({ ...GOOD, slides: [...GOOD.slides.slice(1), GOOD.slides[0]] })).toBeNull();
    expect(lib.checkPost({ ...GOOD, caption: "Simple — and free. Message me." })?.caption).toBe("Simple, and free. Message me.");
  });
});

describe("POST /api/social/draft", () => {
  test("is for a signed-in founder only, and the model is not asked for anyone else", async () => {
    world.modelText = JSON.stringify({ posts: [GOOD] });
    expect((await asFounder({ count: 1 }, null)).status).toBe(401);
    world.rank = 50;
    expect((await asFounder({ count: 1 })).status).toBe(403);
    expect(world.calls.some((c) => c.url.includes("anthropic"))).toBe(false);
  });
  test("hands back only the posts that pass, and saves nothing", async () => {
    world.modelText = JSON.stringify({ posts: [GOOD, { ...GOOD, title: "Bad one", caption: "70% of sites are slow." }] });
    const out = await asFounder({ count: 2, avoid: ["Old post"] });
    expect(out.status).toBe(200);
    expect((out.body.posts as Json[]).map((p) => p.title)).toEqual(["They pick in five minutes"]);
    expect(world.calls.some((c) => c.url.includes("/rest/v1/social_posts"))).toBe(false);
  });
});

describe("the daily job", () => {
  const POST = { id: "p1", title: "They pick in five minutes", caption: "Words.", images: ["https://cdn.example/1.jpg", "https://cdn.example/2.jpg", "https://cdn.example/3.jpg"] };

  test("without the cron secret nothing is read or published", async () => {
    expect((await cron("", "w".repeat(32))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });
  test("with nothing due, nothing goes to Instagram", async () => {
    const out = await cron();
    expect(out.body.results).toEqual([]);
    expect(toInstagram()).toHaveLength(0);
  });
  test("a dry run lists what would go out and changes nothing", async () => {
    world.due = [POST];
    expect((await cron("?dry=1")).body.due).toEqual(["They pick in five minutes"]);
    expect(toInstagram()).toHaveLength(0);
    expect(patches()).toHaveLength(0);
  });
  test("an approved post goes out as a carousel: each picture, the set, then publish", async () => {
    world.due = [POST];
    const out = await cron();
    expect(out.body.results?.[0]).toMatchObject({ status: "published" });
    const ig = toInstagram();
    expect(ig.slice(0, 3).map((c) => c.body)).toEqual(POST.images.map((image_url) => ({ image_url, is_carousel_item: true })));
    expect(ig[3].body).toEqual({ media_type: "CAROUSEL", children: "c1,c2,c3", caption: "Words." });
    expect(ig[ig.length - 1].url).toBe("https://graph.facebook.com/v25.0/777/media_publish");
    expect(patches()[0].body).toMatchObject({ status: "published", ig_media_id: "ig_post_1" });
  });
  test("a token from the older Instagram-login setup is sent to Instagram's own address", async () => {
    process.env.INSTAGRAM_ACCESS_TOKEN = "IGAAfake";
    world.due = [POST];
    await cron();
    expect(toInstagram().every((c) => c.url.startsWith("https://graph.instagram.com/v25.0/"))).toBe(true);
  });
  test("a refusal from Instagram marks the post failed with the reason, and it is not published", async () => {
    world.due = [POST];
    world.igFailAt = "/media";
    const out = await cron();
    expect(out.body.results?.[0]).toMatchObject({ status: "failed", detail: "The image could not be fetched." });
    expect(patches()[0].body).toMatchObject({ status: "failed", error: "The image could not be fetched." });
    expect(toInstagram().some((c) => c.url.endsWith("/media_publish"))).toBe(false);
  });
  test("without the Instagram keys the approved post is kept as it is and Instagram is never called", async () => {
    delete process.env.INSTAGRAM_ACCESS_TOKEN;
    world.due = [POST];
    const out = await cron();
    expect(String((out.body as Json).waiting)).toContain("INSTAGRAM_ACCESS_TOKEN");
    expect(toInstagram()).toHaveLength(0);
    expect(patches()).toHaveLength(0);
  });
});

describe("how a post has done", () => {
  const ANSWER = { data: [{ name: "reach", values: [{ value: 412 }] }, { name: "saved", values: [{ value: 9 }] }, { name: "shares", total_value: { value: 3 } }, { name: "likes", values: [{}] }, { name: "made_up", values: [{ value: 5 }] }] };

  test("only known numbers are kept, and one Instagram did not give is absent, not zero", () => {
    expect(lib.parseInsights(ANSWER)).toEqual({ reach: 412, saved: 9, shares: 3 });
    expect(lib.parseInsights({})).toEqual({});
  });
  test("the daily job saves the numbers on each published post", async () => {
    world.published = [{ id: "p9", ig_media_id: "ig9" }];
    world.insights = ANSWER;
    const out = await cron();
    expect((out.body as Json).insights).toEqual({ read: 1, failed: 0 });
    expect(toInstagram()[0].url).toContain("/ig9/insights?metric=reach,views,saved");
    expect(patches()[0].url).toContain("id=eq.p9");
    expect(patches()[0].body).toMatchObject({ insights: { reach: 412, saved: 9, shares: 3 }, insights_error: null });
  });
  test("a refusal keeps the old numbers and records the reason, after one try with the shorter list", async () => {
    world.published = [{ id: "p9", ig_media_id: "ig9" }];
    const out = await cron();
    expect((out.body as Json).insights).toEqual({ read: 0, failed: 1, error: "This token cannot read insights." });
    expect(toInstagram()).toHaveLength(2);
    expect(patches()[0].body).toEqual({ insights_error: "This token cannot read insights." });
  });
  test("asking for them now is for a signed-in founder only", async () => {
    world.published = [{ id: "p9", ig_media_id: "ig9" }];
    world.insights = ANSWER;
    expect((await numbersNow(null)).status).toBe(401);
    world.rank = 50;
    expect((await numbersNow()).status).toBe(403);
    expect(toInstagram()).toHaveLength(0);
    world.rank = 99;
    expect((await numbersNow()).body).toMatchObject({ status: "ok", read: 1, failed: 0 });
  });
});

describe("POST /api/social/publish", () => {
  const ID = "33333333-3333-4333-8333-333333333333";
  /** @param body The JSON body. @param token The sign-in token, or null to send none. */
  const now = async (body: unknown, token: string | null = "t") => {
    const raw = JSON.stringify(body);
    const timestamp = new Date().toISOString();
    const sig = createHmac("sha256", process.env.EMAIL_HMAC_SECRET!).update(`${timestamp}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
    const r = await draftRoute.POST(new Request("http://site/api/social/publish", { method: "POST", headers: { authorization: `Bearer ${sig}`, timestamp, "content-type": "application/json", ...(token ? { "x-user-token": token } : {}) }, body: raw }));
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
  };

  test("publishes an approved post now and marks it published", async () => {
    world.one = { id: ID, caption: "Words.", images: ["https://cdn.example/1.jpg"], status: "approved" };
    expect((await now({ id: ID })).body).toEqual({ status: "ok", story: "none" });
    expect(toInstagram().at(-1)?.url).toContain("/media_publish");
    expect(patches()[0].body).toMatchObject({ status: "published", ig_media_id: "ig_post_1" });
  });
  test("a draft, a missing post or a non-founder never reaches Instagram", async () => {
    world.one = { id: ID, caption: "Words.", images: ["https://cdn.example/1.jpg"], status: "draft" };
    expect((await now({ id: ID })).status).toBe(409);
    world.one = null;
    expect((await now({ id: ID })).status).toBe(404);
    expect((await now({ id: "nope" })).status).toBe(400);
    world.rank = 50;
    expect((await now({ id: ID })).status).toBe(403);
    expect(toInstagram()).toHaveLength(0);
  });
  test("a refusal marks the post failed with Instagram's reason", async () => {
    world.one = { id: ID, caption: "Words.", images: ["https://cdn.example/1.jpg"], status: "approved" };
    world.igFailAt = "/media";
    const out = await now({ id: ID });
    expect(out.status).toBe(502);
    expect(patches()[0].body).toMatchObject({ status: "failed", error: "The image could not be fetched." });
  });
});

describe("the closing question and the story", () => {
  const ID = "33333333-3333-4333-8333-333333333333";
  test("a question goes under the caption on its own line, and one with a figure or no question mark is left off", () => {
    expect(lib.checkPost({ ...GOOD, question: "What do callers ask you first?" })?.caption).toBe(`${GOOD.caption}\n\nWhat do callers ask you first?`);
    expect(lib.checkPost({ ...GOOD, question: "Tell me below" })?.caption).toBe(GOOD.caption);
    expect(lib.checkPost({ ...GOOD, question: "Do 90% of your calls come from the site?" })?.caption).toBe(GOOD.caption);
  });
  test("a post with a story picture also goes on the story, as a plain picture", async () => {
    world.story = true;
    world.due = [{ id: ID, title: "T", caption: "Words.", images: ["https://cdn.example/1.jpg"] }];
    const out = await cron();
    expect(out.body.results?.[0]).toMatchObject({ status: "published", story: "published" });
    const story = toInstagram().find((c) => c.body?.media_type === "STORIES");
    expect(story?.body).toEqual({ image_url: `https://db.example/storage/v1/object/public/chat-images/social/${ID}/story.jpg`, media_type: "STORIES" });
  });
  test("a post without one is published all the same, and no story is tried", async () => {
    world.due = [{ id: ID, title: "T", caption: "Words.", images: ["https://cdn.example/1.jpg"] }];
    const out = await cron();
    expect(out.body.results?.[0]).toMatchObject({ status: "published", story: "none" });
    expect(toInstagram().some((c) => c.body?.media_type === "STORIES")).toBe(false);
  });
});

describe("a reel for the clips page", () => {
  const REEL = { id: "44444444-4444-4444-8444-444444444444", title: "Cora in ten seconds", caption: "Words.", images: [], status: "approved", format: "reel", account: "clips", video_url: "https://cdn.example/clip.mp4" };
  const withKeys = () => {
    process.env.INSTAGRAM_CLIPS_ACCESS_TOKEN = "EAAclips";
    process.env.INSTAGRAM_CLIPS_USER_ID = "888";
  };

  test("the first run hands the video to the clips page and keeps the container", async () => {
    withKeys();
    world.due = [REEL];
    world.igStatus = "IN_PROGRESS";
    const out = await cron();
    expect(out.body.results?.[0]).toMatchObject({ status: "processing" });
    expect(toInstagram()[0]).toMatchObject({ url: "https://graph.facebook.com/v25.0/888/media", body: { media_type: "REELS", video_url: "https://cdn.example/clip.mp4", caption: "Words.", share_to_feed: true } });
    expect(patches()[0].body).toMatchObject({ ig_container_id: "c1" });
    expect(toInstagram().some((c) => c.url.endsWith("/media_publish"))).toBe(false);
  });
  test("a later run publishes it once Instagram has taken it in, without handing it over twice", async () => {
    withKeys();
    world.due = [{ ...REEL, ig_container_id: "c1" }];
    const out = await cron();
    expect(out.body.results?.[0]).toMatchObject({ status: "published" });
    expect(toInstagram().filter((c) => c.url.endsWith("/media"))).toHaveLength(0);
    expect(toInstagram().at(-1)?.url).toBe("https://graph.facebook.com/v25.0/888/media_publish");
    expect(patches()[0].body).toMatchObject({ status: "published", ig_media_id: "ig_post_1", ig_container_id: null });
  });
  test("without the clips page's keys it waits untouched, and the studio's keys are never used for it", async () => {
    delete process.env.INSTAGRAM_CLIPS_ACCESS_TOKEN;
    world.due = [REEL];
    const out = await cron();
    expect(out.body.results?.[0]).toMatchObject({ status: "waiting" });
    expect(toInstagram()).toHaveLength(0);
    expect(patches()).toHaveLength(0);
  });
});
