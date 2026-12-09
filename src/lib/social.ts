/**
 * Posts for the studio's Instagram page: writing a week of them, checking them, and publishing one.
 *
 * Two rules run through this file.
 *   A number in a post is never the model's. Every figure comes from FACTS below, each with the study it is
 *   from; the model may only point at a fact by id, and this file writes the figure and the source in.
 *   Nothing here decides to publish. The daily job (../app/api/cron/social-publish) publishes only posts the
 *   desktop app approved. Since December 2026 the app approves a written batch by itself, so a batch is read
 *   twice here before it is handed over: checkPost holds every post to the rules, and reviewPosts has the
 *   model read each one again as the last reader, to drop what should not go out and rewrite what is weak.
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

/** The ways a post's slides are drawn. The desktop app draws them; here a batch is only dealt them in turn, so the page does not look the same every day. */
export const LOOKS = ["paper", "ink", "stone"] as const;
export type Look = (typeof LOOKS)[number];

/** The words over the two halves of a versus slide. They are written from here, never by the model. */
export const PAIRS = {
  myth: ["What owners think", "What customers do"],
  before: ["Before", "After"],
} as const;
export type Pair = keyof typeof PAIRS;

/** The shapes a post can take, dealt in turn like the looks, and what each one is, as the model is told. */
export const FORMATS = {
  problem: "hook, then a stat or a list that shows the problem, then the fix.",
  myth: 'hook, then a versus slide with pair "myth" (left: what the owner believes about their site; right: what a customer really does), then the fix.',
  steps: "hook, then a steps slide: a check the owner can do on their own phone in a minute to see the problem for themselves, then the fix.",
  before: 'hook, then a versus slide with pair "before" (left: the weak wording a site has now; right: the wording that gets the call), then the fix.',
} as const;
export type Format = keyof typeof FORMATS;

/** One slide of a carousel. */
export type Slide =
  | { kind: "hook"; headline: string; sub?: string; look?: Look }
  | { kind: "stat"; stat: string; text: string; source: string }
  | { kind: "list"; headline: string; items: string[] }
  | { kind: "versus"; headline: string; pair: Pair; left: { label: string; text: string }; right: { label: string; text: string } }
  | { kind: "steps"; headline: string; steps: { title: string; body: string }[] }
  | { kind: "say"; text: string }
  | { kind: "phone"; headline: string; good: boolean; screen: PhoneScreen; notes: { text: string; at: NoteAt }[] }
  | { kind: "fix"; headline: string; body: string };

/** The photographs the desktop app has for the top of a made-up site, by the trade they show. */
export const PICTURES = ["roof", "garden", "plumbing", "cafe", "clinic"] as const;

/** Where on the phone a handwritten note points: the top bar, the first line, or where the button is or should be. */
export const NOTE_AT = ["top", "line", "button"] as const;
export type NoteAt = (typeof NOTE_AT)[number];

/** What a drawn phone shows: the first screen of a made-up business's site. Never a real business. */
export interface PhoneScreen {
  /** The made-up business's name. */
  brand: string;
  /** The first line on the page. */
  line: string;
  /** Whether the phone number shows at the top. */
  number: boolean;
  /** The words on the button, when there is one. */
  button?: string;
  picture: (typeof PICTURES)[number];
}

/** A post as written, before anyone has said yes to it. */
export interface DraftPost {
  title: string;
  slides: Slide[];
  caption: string;
}

/** A figure written out by hand: "40%", "40 percent", "9 out of 10", "3x". */
const FIGURE = /\d+\s?(%|percent|x\b)|\b\d+\s+(out of|in)\s+\d+/i;

/** A promise of a result. The page shows problems and fixes; it never says what a fix will earn. */
const PROMISE = /\bguarantee|#1\b|\bnumber one\b|\bbest in\b|\b(double|triple) your\b/i;

/**
 * The words of a slide that the model wrote. A stat slide has none: its words come from FACTS.
 * @param s The slide.
 */
const wordsOf = (s: Slide): string[] =>
  s.kind === "stat" ? [] : s.kind === "hook" ? [s.headline, s.sub ?? ""] : s.kind === "list" ? [s.headline, ...s.items] : s.kind === "versus" ? [s.headline, s.left.text, s.right.text] : s.kind === "steps" ? [s.headline, ...s.steps.flatMap((t) => [t.title, t.body])] : s.kind === "say" ? [s.text] : s.kind === "phone" ? [s.headline, s.screen.brand, s.screen.line, s.screen.button ?? "", ...s.notes.map((n) => n.text)] : [s.headline, s.body];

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
  // A post that has been through here before carries its question as the caption's last paragraph. Take it back off, so checking twice gives the same post.
  const whole = typeof r.caption === "string" ? r.caption : "";
  const cut = whole.lastIndexOf("\n\n");
  const carried = !r.question && cut > 0 && whole.slice(cut).trim().endsWith("?");
  const caption = clean(carried ? whole.slice(0, cut) : whole, 600);
  const given = Array.isArray(r.slides) ? r.slides : [];
  if (!title || !caption || given.length < 4 || given.length > 9) return null;
  const slides: Slide[] = [];
  for (const g of given) {
    if (!g || typeof g !== "object") return null;
    const s = g as Record<string, unknown>;
    if (s.kind === "stat") {
      // By id when the model wrote it; by its exact figure and wording when the post has been through here before.
      const fact = FACTS.find((f) => f.id === s.fact) ?? FACTS.find((f) => f.stat === s.stat && f.text === s.text);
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
    } else if (s.kind === "versus") {
      const headline = clean(s.headline, 80);
      const pair = s.pair === "myth" || s.pair === "before" ? s.pair : null;
      /** @param v One half: its words, or the half as stored, with its label. */
      const half = (v: unknown) => clean(v && typeof v === "object" ? (v as { text?: unknown }).text : v, 110);
      const left = half(s.left);
      const right = half(s.right);
      if (!headline || !pair || !left || !right) return null;
      slides.push({ kind: "versus", headline, pair, left: { label: PAIRS[pair][0], text: left }, right: { label: PAIRS[pair][1], text: right } });
    } else if (s.kind === "steps") {
      const headline = clean(s.headline, 80);
      const steps = (Array.isArray(s.steps) ? s.steps : [])
        .map((t) => ({ title: clean((t as { title?: unknown } | null)?.title, 40), body: clean((t as { body?: unknown } | null)?.body, 110) }))
        .filter((t) => t.title && t.body)
        .slice(0, 3);
      if (!headline || steps.length < 2) return null;
      slides.push({ kind: "steps", headline, steps });
    } else if (s.kind === "say") {
      const text = clean(s.text, 120);
      if (!text) return null;
      slides.push({ kind: "say", text });
    } else if (s.kind === "phone") {
      // One phone a post at most: a second one is left out, not a reason to refuse the post.
      if (slides.some((x) => x.kind === "phone")) continue;
      const headline = clean(s.headline, 60);
      const sc = (s.screen && typeof s.screen === "object" ? s.screen : {}) as Record<string, unknown>;
      const brand = clean(sc.brand, 22);
      const line = clean(sc.line, 60);
      const button = clean(sc.button, 16);
      const picture = PICTURES.find((x) => x === sc.picture) ?? "roof";
      const notes = (Array.isArray(s.notes) ? s.notes : [])
        .map((n) => ({ text: clean((n as { text?: unknown } | null)?.text, 20), at: NOTE_AT.find((x) => x === (n as { at?: unknown } | null)?.at) }))
        .filter((n): n is { text: string; at: NoteAt } => !!n.text && !!n.at)
        // One note for each place at most, or two would be written on top of each other.
        .filter((n, i, all) => all.findIndex((x) => x.at === n.at) === i);
      if (!headline || !brand || !line || notes.length < 2) return null;
      // The fixed version of a site shows the number and has a button, whatever the model wrote; the broken one keeps what it was given.
      const good = s.good === true;
      slides.push({ kind: "phone", headline, good, screen: { brand, line, number: good || sc.number === true, ...(good || button ? { button: button || "Call now" } : {}), picture }, notes });
    } else if (s.kind === "fix") {
      const headline = clean(s.headline, 90);
      const body = clean(s.body, 200);
      if (!headline || !body) return null;
      slides.push({ kind: "fix", headline, body });
    } else return null;
  }
  if (slides.length < 4) return null;
  if (slides[0].kind !== "hook" || slides[slides.length - 1].kind !== "fix") return null;
  // The model's own words may not carry a figure: those come only from FACTS.
  const own = [title, caption, ...slides.flatMap(wordsOf)];
  if (own.some((t) => FIGURE.test(t) || PROMISE.test(t))) return null;
  // A closing question, on a line of its own, gives a reader something to answer. A post without a usable one keeps its caption as written.
  const question = clean(carried ? whole.slice(cut) : r.question, 110);
  const asks = question.endsWith("?") && !FIGURE.test(question) && !PROMISE.test(question);
  return { title, slides, caption: asks ? `${caption}\n\n${question}` : caption };
}

/**
 * Gives a post its look, kept on its first slide, which is always the hook.
 * @param post The post.
 * @param look How its slides are drawn. Anything that is not a known look leaves the post as it is.
 */
export function dress(post: DraftPost, look: unknown): DraftPost {
  const first = post.slides[0];
  if (first?.kind !== "hook" || !LOOKS.includes(look as Look)) return post;
  return { ...post, slides: [{ ...first, look: look as Look }, ...post.slides.slice(1)] };
}

/**
 * A checked post as the model is shown it: a stat slide by its fact's id, a versus slide by its two
 * sentences, and the question apart from the caption. It is the shape checkPost reads.
 * @param post The post.
 */
export function forModel(post: DraftPost): Record<string, unknown> {
  const cut = post.caption.lastIndexOf("\n\n");
  const asks = cut > 0 && post.caption.trim().endsWith("?");
  return {
    title: post.title,
    slides: post.slides.map((s) =>
      s.kind === "stat"
        ? { kind: "stat", fact: FACTS.find((f) => f.stat === s.stat && f.text === s.text)?.id ?? "" }
        : s.kind === "versus"
          ? { kind: "versus", headline: s.headline, pair: s.pair, left: s.left.text, right: s.right.text }
          : s.kind === "hook"
            ? { kind: "hook", headline: s.headline, ...(s.sub ? { sub: s.sub } : {}) }
            : s,
    ),
    caption: asks ? post.caption.slice(0, cut) : post.caption,
    question: asks ? post.caption.slice(cut + 2) : "",
  };
}

/** The rules of the page's voice, told to the writer and to the second reader alike. */
const VOICE = "Plain words. No jargon: say 'the lock in the address bar', not 'SSL'. Short sentences. Never a long dash. No hashtags. No emoji. Never name a real business. Never promise a result: say what is wrong and what to do, not what it will earn.";

/** The kinds of slide, as the model writes them. */
const KINDS = [
  '  {"kind":"hook","headline":"<under 80 characters, blunt>","sub":"<optional, under 100>"}',
  '  {"kind":"stat","fact":"<the id of one entry in `facts`>"}  The figure and its source are filled in for you.',
  '  {"kind":"list","headline":"<under 70>","items":["<2 to 4 items, each under 36 characters>"]}',
  '  {"kind":"versus","headline":"<under 70>","pair":"myth" or "before","left":"<one sentence, under 100>","right":"<one sentence, under 100>"}  The two labels are filled in for you.',
  '  {"kind":"steps","headline":"<under 70>","steps":[{"title":"<under 36>","body":"<under 100>"}]}  2 or 3 steps. They are numbered for you.',
  '  {"kind":"say","text":"<one sentence that lands, under 110>"}',
  `  {"kind":"phone","headline":"<under 50>","good":false,"screen":{"brand":"<a made-up business name, under 20>","line":"<the first line on its site, under 55>","number":false,"button":"","picture":"${PICTURES.join("|")}"},"notes":[{"text":"<2 to 4 words, as if written by hand>","at":"top|line|button"}]}  The first screen of a made-up business's site on a phone, with 2 or 3 handwritten notes: at "top" about the phone number, at "line" about the first line, at "button" about what there is to tap. "good":false shows the problem; "good":true shows it fixed. \`picture\` is the trade.`,
  '  {"kind":"fix","headline":"<under 80>","body":"<under 180, what to do>"}',
].join("\n");

/**
 * Writes a batch of posts for the page: the first reading. Each post is dealt a shape and a look in turn,
 * carrying on from where the last batch stopped, so the page does not repeat itself.
 * @param count How many to write, at most 7.
 * @param avoid Titles of posts already written, so the same problem is not written twice. How many there are also decides where the turn of shapes and looks starts.
 * @param worked The opening lines of the posts readers saved and shared most, best first. Empty until the page has numbers.
 * @returns The posts that passed checkPost; or why nothing could be written.
 */
export async function draftWeek(count: number, avoid: string[], worked: string[] = []): Promise<{ ok: true; posts: DraftPost[] } | { ok: false; error: string }> {
  const n = Math.min(Math.max(Math.round(count) || 7, 1), 7);
  const formats = Object.keys(FORMATS) as Format[];
  const plan = Array.from({ length: n }, (_, i) => ({ post: i + 1, format: formats[(avoid.length + i) % formats.length], look: LOOKS[(avoid.length + i) % LOOKS.length], phone: (avoid.length + i) % 2 === 0 }));
  const out = await askAxon(
    {
      maxTokens: 6000,
      keys: ["posts"],
      ask: [
        `Write ${n} Instagram carousel posts for a page that shows owners of small local businesses (landscapers, roofers, plumbers, dentists, cafes) why their website loses them customers. The writer is a developer who builds business websites, and the page exists so an owner messages him to have their site looked at.`,
        `Each post is ONE problem and ONE fix the owner could ask for today. ${VOICE}`,
        "The hook is what stops an owner scrolling: name what they are losing, in their words (a call, a booking, a customer who went next door), not a feature of a website.",
        "A post has 7 to 9 slides. The first is a hook, the last is a fix. The hook's headline is 8 words at most; its `sub` may tell them to swipe. Kinds of slide:",
        KINDS,
        "Each post has a format, given in `plan` by the post's place. Write the posts in that order. The formats:",
        ...formats.map((f) => `  ${f}: ${FORMATS[f]}`),
        "Between the hook and the fix add stat, list and say slides so each slide moves the owner one step. One idea a slide, few words. Do not open two posts the same way.",
        "`plan` also says whether a post has a phone slide. Where `phone` is true, the post has exactly one, placed where the owner should see the problem (or, in the before format, the fix) with their own eyes. Where it is false, the post has none. Never two.",
        "You may not write any number with a percent sign, 'percent', 'x times' or 'N out of N' anywhere. The only figures in a post are stat slides, by id. A post needs no stat slide.",
        "`caption`: 2 to 3 sentences in the same voice, ending with: Message me \"check\" and I will look at your site.",
        "`question`: one short question the owner can answer in a few words about their own business, under 90 characters, ending with a question mark. It is put under the caption to start the comments. Not a yes or no question, and not about hiring anyone.",
        "`title`: a 3 to 6 word name for the post, not published.",
        "Do not repeat a problem from `already`. Make the posts different from each other.",
        ...(worked.length ? ["`worked` holds the opening lines readers saved and shared most so far, best first. Learn from what they have in common. Do not reuse their problems."] : []),
        'Shape: {"posts":[{"title":"","slides":[],"caption":"","question":""}]}',
      ].join("\n"),
    },
    JSON.stringify({ facts: FACTS.map((f) => ({ id: f.id, says: `${f.stat} ${f.text}` })), plan: plan.map(({ post, format, phone }) => ({ post, format, phone })), already: avoid.slice(0, 60), ...(worked.length ? { worked: worked.slice(0, 5) } : {}) }),
  );
  if (!out.ok) return { ok: false, error: out.error };
  // A post keeps the look of its place in the plan, whether or not the ones before it passed.
  const posts = (Array.isArray(out.result.posts) ? out.result.posts : [])
    .slice(0, n)
    .map((raw, i) => {
      const post = checkPost(raw);
      return post ? dress(post, plan[i].look) : null;
    })
    .filter((p): p is DraftPost => p !== null);
  if (posts.length === 0) return { ok: false, error: "Nothing that was written passed the checks. Try again." };
  return { ok: true, posts };
}

/** What the second reading did with one post. */
export interface Review {
  title: string;
  verdict: "kept" | "improved" | "dropped";
  /** What was changed, or why it was dropped. Empty for a post kept as written. */
  why: string;
}

/**
 * Reads a written batch again as its last reader, now that nobody approves posts by hand: drops a post that
 * should not go out, and rewrites one that is weak. A rewrite is held to the same rules as a first draft,
 * and one that breaks them is thrown away in favour of the post as first written.
 * @param given The posts to read, as they were handed to the app. Each is checked again before it is trusted.
 * @returns The posts to keep, in order, each with the look it came with, and what was done with every post; or why the reading could not be done, in which case the caller still has the first drafts.
 */
export async function reviewPosts(given: unknown[]): Promise<{ ok: true; posts: DraftPost[]; review: Review[] } | { ok: false; error: string }> {
  const first = given.slice(0, 7).map((raw) => {
    const post = checkPost(raw);
    const hook = (raw as { slides?: { look?: unknown }[] } | null)?.slides?.[0];
    return { post: post ? dress(post, hook?.look) : null, title: clean((raw as { title?: unknown } | null)?.title, 80) || "Untitled" };
  });
  const sound = first.flatMap((f, index) => (f.post ? [{ index, ...forModel(f.post) }] : []));
  if (sound.length === 0) return { ok: true, posts: [], review: first.map((f) => ({ title: f.title, verdict: "dropped", why: "It did not pass the checks." })) };
  const out = await askAxon(
    {
      maxTokens: 6000,
      keys: ["reviews"],
      ask: [
        "You are the last reader of posts for an Instagram page before they are published. Nobody reads them after you. The page shows owners of small local businesses (landscapers, roofers, plumbers, dentists, cafes) why their website loses them customers. It is written by a developer who builds business websites, and it exists so an owner messages him the word \"check\" to have their site looked at.",
        "Read each post in `posts` twice.",
        'First, as a check. Give the verdict "drop" if the post: names or points at a real business; promises a result (more calls, more sales, a ranking); says something about websites or customers that is not plainly true; gives advice that could harm a site; or is about more than one problem.',
        'Second, as an owner scrolling past. Give the verdict "better" and return the whole post rewritten if any of these is weak:',
        "  The hook. Would a roofer stop for it? It should name what the owner is losing, in their words, not describe a feature of a website.",
        "  The middle. Each slide should move the owner one step toward seeing the problem on their own site. Cut a slide that repeats another.",
        "  The fix. Something the owner can ask for today, said so concretely they could forward it to whoever looks after their site.",
        "  The caption. It should read like a person talking, give the owner a reason to care, and end with: Message me \"check\" and I will look at your site.",
        "  The question. Easy to answer in a few words about their own business.",
        `A rewrite keeps the post's one problem and its format, has 7 to 9 slides, opens with a hook of 8 words at most and closes with a fix. It has one phone slide at most, and a business on it is always made up. ${VOICE}`,
        "Kinds of slide:",
        KINDS,
        "You may not write any number with a percent sign, 'percent', 'x times' or 'N out of N' anywhere. A stat slide stays a fact id; you may use a different fact from `facts` if it fits the post better.",
        'If a post is already good, give the verdict "keep" and leave `post` out. Do not rewrite for the sake of it.',
        "`why`: under 110 characters, in plain words: what you changed, or why the post was dropped. Empty for keep.",
        'Shape: {"reviews":[{"index":0,"verdict":"keep","why":"","post":{"title":"","slides":[],"caption":"","question":""}}]}',
      ].join("\n"),
    },
    JSON.stringify({ facts: FACTS.map((f) => ({ id: f.id, says: `${f.stat} ${f.text}` })), posts: sound }),
  );
  if (!out.ok) return { ok: false, error: out.error };
  const said = (Array.isArray(out.result.reviews) ? out.result.reviews : []) as Record<string, unknown>[];
  const posts: DraftPost[] = [];
  const review: Review[] = [];
  first.forEach((f, index) => {
    if (!f.post) return void review.push({ title: f.title, verdict: "dropped", why: "It did not pass the checks." });
    const r = said.find((x) => x && Number(x.index) === index);
    const why = clean(r?.why, 140);
    if (r?.verdict === "drop") return void review.push({ title: f.post.title, verdict: "dropped", why: why || "The second reading dropped it." });
    const rewritten = r?.verdict === "better" ? checkPost(r.post) : null;
    if (rewritten) {
      posts.push(dress(rewritten, f.post.slides[0].kind === "hook" ? f.post.slides[0].look : undefined));
      return void review.push({ title: rewritten.title, verdict: "improved", why });
    }
    posts.push(f.post);
    review.push({ title: f.post.title, verdict: "kept", why: r?.verdict === "better" ? "The rewrite broke a rule, so the first version stands." : "" });
  });
  return { ok: true, posts, review };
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

/**
 * Says, for each page, whether its access token can see its own Instagram account, for when Instagram
 * refuses the numbers and the reason it gives does not say why. The usual causes are a token made for the
 * other page, the two tokens saved under each other's names, or a token that was not given the account.
 * No token is ever part of the answer.
 * @returns One sentence a page, for the pages whose keys are set.
 */
export async function diagnoseKeys(): Promise<string> {
  const said: string[] = [];
  for (const account of ["atlas", "clips"] as const) {
    const { token, user, names } = keysFor(account);
    if (!token || !user) continue;
    const label = account === "atlas" ? "The studio's token" : "The clips page's token";
    const own = await ig("GET", `/${user}?fields=username`, token);
    if (own.ok && own.json.username) {
      said.push(`${label} sees @${String(own.json.username)}, as it should.`);
      continue;
    }
    // It cannot see its own page. See whether it was made for the other one.
    const other = keysFor(account === "atlas" ? "clips" : "atlas").user;
    const theirs = other ? await ig("GET", `/${other}?fields=username`, token) : null;
    said.push(theirs?.ok && theirs.json.username ? `${label} cannot see its own account but does see @${String(theirs.json.username)}: it was made for the other page, or the two tokens are saved under each other's names (${names}).` : `${label} cannot see its own account or the other page's (${reason(own.json)}). Make it again and choose that Instagram account when Meta asks which to give access to.`);
  }
  return said.join(" ");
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
