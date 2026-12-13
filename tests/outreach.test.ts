/**
 * outreach.test.ts. Finding businesses on Google Maps listings and sending approved emails, with no desktop open.
 *
 *   bun test
 *
 * Google, the model, the database, the Gmail door and other people's websites are replaced by one fake
 * `fetch`. What is checked: which listings are kept and how each is sorted, that only the place ID is kept
 * from Google, that nothing is sent without a yes, the day's cap, and that sending stops itself.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

process.env.CRON_SECRET = "c".repeat(32);
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.ANTHROPIC_API_KEY = "sk-ant-fake";
process.env.GOOGLE_PLACES_KEY = "places-key";
process.env.OUTREACH_GMAIL_URL = "https://b2b.example";
process.env.OUTREACH_SENDER_SUPA_ID = "11111111-1111-4111-8111-111111111111";
process.env.OUTREACH_COMPANY_NAME = "CodeWithAli";

type Json = Record<string, unknown>;
type Call = { method: string; url: string; body: Json | null };

const world = {
  calls: [] as Call[],
  /** Listings each search returns, as Google sends them. */
  places: [] as Json[],
  /** Pages of the websites that exist, by address. */
  pages: {} as Record<string, string>,
  modelText: "",
  /** Rows the database returns, by table. */
  rows: {} as Record<string, Json[]>,
  /** What the Gmail door answers a send with. */
  sendStatus: 200,
  bounces: [] as Json[],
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
  if (url.startsWith("https://db.example/rest/v1/")) {
    const table = url.slice("https://db.example/rest/v1/".length).split("?")[0];
    return method === "GET" ? json(world.rows[table] ?? []) : json([{}], 201);
  }
  if (url.startsWith("https://places.googleapis.com/v1/places:searchText")) return json({ places: world.places });
  if (url.includes("api.anthropic.com")) return json({ content: [{ type: "text", text: world.modelText }], stop_reason: "end_turn" });
  if (url === "https://b2b.example/api/gmail/send") return world.sendStatus === 200 ? json({ ok: true, gmail_id: "g1", thread_id: "t1" }) : json({ error: "Daily user sending limit exceeded." }, world.sendStatus);
  if (url === "https://b2b.example/api/gmail/bounces") return json({ ok: true, bounces: world.bounces });
  if (url in world.pages) return new Response(world.pages[url], { status: 200, headers: { "content-type": "text/html" } });
  return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
};

let find: { GET: (r: Request) => Promise<Response> };
let send: { GET: (r: Request) => Promise<Response> };
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  find = await import("../src/app/api/cron/leads-find/route");
  send = await import("../src/app/api/cron/leads-send/route");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], places: [], pages: {}, modelText: "", rows: { outreach_state: [{ auto: false, paused: null }] }, sendStatus: 200, bounces: [] });
});

const cron = (path: string, secret = process.env.CRON_SECRET!) => new Request(`http://site/api/cron/${path}`, { headers: { authorization: `Bearer ${secret}` } });
const posted = (table: string) => world.calls.filter((c) => c.method === "POST" && c.url.includes(`/rest/v1/${table}`)).map((c) => c.body!);
const patched = (table: string) => world.calls.filter((c) => c.method === "PATCH" && c.url.includes(`/rest/v1/${table}`));
const listing = (id: string, name: string, extra: Json = {}) => ({ id, displayName: { text: name }, nationalPhoneNumber: "(408) 555-0134", rating: 4.9, userRatingCount: 80, businessStatus: "OPERATIONAL", ...extra });
const SIGNED = "Ali Alibrahimi, Atlas Studio\n1060 Lincoln Ave, Suite 20 #1202, San Jose, CA 95125, United States\n\nIf you'd rather not hear from me, reply and say so, and I won't write again.";

describe("which listings are kept, and how each is sorted", () => {
  test("a listing must be operating, have ten reviews and not be a chain", async () => {
    const { unfit, isChain } = await import("../src/lib/places");
    const p = { id: "a", name: "Lopez Hauling", phone: null, rating: 4.8, reviews: 40, website: null, open: true };
    expect(unfit(p)).toBeNull();
    expect(unfit({ ...p, reviews: 9 })).toBe("under 10 reviews");
    expect(unfit({ ...p, open: false })).toBe("not operating");
    expect(unfit({ ...p, name: "1-800-GOT-JUNK? San Jose" })).toBe("a chain");
    expect(isChain("College Hunks Hauling Junk and Moving")).toBe(true);
    expect(isChain("Junk King San Jose")).toBe(true);
    expect(isChain("King of Junk Hauling")).toBe(false);
  });
  test("no website, a social page as the website, or a site of its own", async () => {
    const { groupOf } = await import("../src/lib/places");
    const p = { id: "a", name: "x", phone: null, rating: 5, reviews: 20, open: true };
    expect(groupOf({ ...p, website: null })).toBe("none");
    for (const w of ["https://www.facebook.com/lopezhauling", "https://m.facebook.com/x", "instagram.com/x", "https://www.yelp.com/biz/x", "https://linktr.ee/x", "https://x.business.site"]) expect(groupOf({ ...p, website: w })).toBe("social");
    expect(groupOf({ ...p, website: "https://lopezhauling.com/contact" })).toBe("site");
  });
  test("each run makes four searches, and five days cover every trade in every city", async () => {
    const { searchesFor } = await import("../src/lib/outreach");
    const all = new Set<string>();
    for (let d = 0; d < 5; d++) for (const s of searchesFor(new Date(Date.UTC(2026, 11, 10 + d, 13)))) all.add(s.query);
    expect(searchesFor(new Date())).toHaveLength(4);
    expect(all.size).toBe(20);
    expect([...all]).toContain("auto detailing in Milpitas, CA");
  });
});

describe("the finder", () => {
  test("refuses a caller without the cron secret", async () => {
    expect((await find.GET(cron("leads-find", "wrong".repeat(8)))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });
  test("keeps a listing with no site as a lead to call, with only its place ID from Google", async () => {
    world.places = [listing("place-none", "Lopez Hauling"), listing("place-fb", "Rivera Detailing", { websiteUri: "https://www.facebook.com/riveradetailing" }), listing("place-few", "New Guy Hauling", { userRatingCount: 3 }), listing("place-chain", "Junk King San Jose")];
    const body = (await (await find.GET(cron("leads-find"))).json()) as { count: Json };
    // Four searches return the same four listings: each is looked at once.
    expect(body.count).toMatchObject({ found: 4, call: 2, filtered: 2, drafted: 0 });
    const leads = posted("leads");
    expect(leads.map((l) => [l.place_id, l.lead_group, l.call_only, l.stage])).toEqual([["place-none", "none", true, "new"], ["place-fb", "social", true, "new"]]);
    // Nothing of Google's but the ID is written anywhere.
    const written = JSON.stringify([...leads, ...posted("places_seen")]);
    for (const secret of ["Lopez Hauling", "Rivera Detailing", "555-0134", "4.9", "facebook.com"]) expect(written).not.toContain(secret);
    expect(posted("places_seen").map((s) => s.verdict).sort()).toEqual(["filtered", "filtered", "lead", "lead"]);
  });
  test("a listing already seen is not looked at again", async () => {
    world.places = [listing("place-none", "Lopez Hauling")];
    world.rows.places_seen = [{ place_id: "place-none" }];
    const body = (await (await find.GET(cron("leads-find"))).json()) as { count: Json };
    expect(body.count).toMatchObject({ found: 0, call: 0 });
    expect(posted("leads")).toHaveLength(0);
  });
  test("a site with a strong finding gets a draft, and one that passes the checks is left out", async () => {
    const words = `<p>${"Bison hauls junk, furniture and yard waste across San Jose every day. ".repeat(10)}</p>`;
    // No form, no booking tool, no quote link, no reviews: two strong findings.
    world.pages["https://bisonhaul.example/"] = `<html><head><title>Junk Removal San Jose | Bison Haul</title><meta name="viewport" content="width=device-width"></head><body>${words}<a href="mailto:info@bisonhaul.example">Email</a><a href="tel:+14085550199">Call</a></body></html>`;
    world.pages["https://finehaul.example/"] = `<html><head><meta name="viewport" content="width=device-width"></head><body>${words}<a href="/quote">Get a quote</a><h2>Reviews</h2><a href="mailto:hi@finehaul.example">Email</a></body></html>`;
    world.places = [listing("place-bison", "Bison Haul", { websiteUri: "https://bisonhaul.example" }), listing("place-fine", "Fine Haul", { websiteUri: "https://www.finehaul.example/" })];
    world.modelText = JSON.stringify({ about: "A junk hauler in San Jose.", contactName: "", why: "The home page has no way to ask for a quote.", idea: "A site with a quote request form.", subject: "Bison Haul site", body: "Hi Bison Haul,\n\nYour home page has no way to ask for a quote: the only options are a phone number and an email address.\n\nWho looks after the site today?", followUpSubject: "One thought", followUpBody: "A quote form would let people send the job details." });
    const body = (await (await find.GET(cron("leads-find"))).json()) as { count: Json };
    expect(body.count).toMatchObject({ drafted: 1, skipped: 1, call: 0 });
    const [lead] = posted("leads");
    expect(lead).toMatchObject({ place_id: "place-bison", lead_group: "site", call_only: false, stage: "drafted", business: "Bison Haul", domain: "bisonhaul.example", email: "info@bisonhaul.example", phone: "(408) 555-0199", offer: "plan" });
    expect(String(lead.draft_body).endsWith(SIGNED)).toBe(true);
    expect(posted("leads")).toHaveLength(1);
    // Finding never sends.
    expect(world.calls.filter((c) => c.url.includes("b2b.example"))).toHaveLength(0);
  });
  test("a dry run saves and drafts nothing", async () => {
    world.places = [listing("place-none", "Lopez Hauling"), listing("place-site", "Site Haul", { websiteUri: "https://sitehaul.example" })];
    const body = (await (await find.GET(new Request("http://site/api/cron/leads-find?dry=1", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }))).json()) as { count: Json };
    expect(body.count).toMatchObject({ call: 1, later: 1 });
    expect(world.calls.filter((c) => c.method !== "GET" && c.url.includes("db.example"))).toHaveLength(0);
  });
});

describe("sending", () => {
  const draft = (id: string, extra: Json = {}) => ({ id, business: `Biz ${id}`, email: `${id}@biz.example`, stage: "drafted", kind: "lead", draft_subject: "Your site", draft_body: `Hi,\n\nYour home page has no way to ask for a quote.\n\nWho runs the site?\n\n${SIGNED}`, do_not_contact: false, call_only: false, approved_at: "2026-12-11T10:00:00Z", created_at: `2026-12-10T0${id}:00:00Z`, ...extra });
  const sends = () => world.calls.filter((c) => c.url === "https://b2b.example/api/gmail/send");
  /** What a table's rows are for one read: drafted leads for the first read of `leads`, sent ones for the second. */
  const withLeads = (drafted: Json[], sent: Json[] = []) => {
    let reads = 0;
    globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      if ((init.method ?? "GET") === "GET" && url.includes("/rest/v1/leads?")) {
        world.calls.push({ method: "GET", url, body: null });
        return json(reads++ === 0 ? drafted : sent);
      }
      return fakeFetch(input, init);
    }) as typeof fetch;
  };

  test("nothing goes without a yes, and a draft marked to call or to leave alone never goes", async () => {
    withLeads([draft("1", { approved_at: null }), draft("2", { call_only: true }), draft("3", { do_not_contact: true }), draft("4")]);
    const body = (await (await send.GET(cron("leads-send"))).json()) as Json;
    expect(body.sent).toBe(1);
    expect(sends().map((c) => c.body!.to)).toEqual(["4@biz.example"]);
    expect(sends()[0].body).toMatchObject({ user_supa_id: process.env.OUTREACH_SENDER_SUPA_ID, company_name: "CodeWithAli", subject: "Your site" });
    // The request says when it was signed, so the B2B site can check it once it holds the secret.
    expect(typeof sends()[0].body!.signed_at).toBe("string");
    expect(patched("leads").map((c) => c.body!.stage)).toEqual(["sent"]);
  });
  test("stops at five a day, counting what already went out today in California", async () => {
    const { toSend, dayStart } = await import("../src/lib/outreach");
    const now = new Date("2026-12-11T18:00:00Z");
    expect(dayStart(now)).toBe("2026-12-11T08:00:00.000Z");
    // 7 PM in California on the 11th is already the 12th in UTC: it still counts as the 11th.
    expect(dayStart(new Date("2026-12-12T03:00:00Z"))).toBe("2026-12-11T08:00:00.000Z");
    const eight = Array.from({ length: 8 }, (_, i) => draft(String(i)) as never);
    expect(toSend(eight, 0, false)).toHaveLength(5);
    expect(toSend(eight, 3, false)).toHaveLength(2);
    expect(toSend(eight, 5, false)).toHaveLength(0);
    expect(toSend([draft("1", { approved_at: null }) as never], 0, false)).toHaveLength(0);
    expect(toSend([draft("1", { approved_at: null }) as never], 0, true)).toHaveLength(1);
  });
  test("a send Gmail refuses stops everything, is not retried, and is said on the phones", async () => {
    withLeads([draft("1"), draft("2"), draft("3")]);
    world.sendStatus = 429;
    const body = (await (await send.GET(cron("leads-send"))).json()) as Json;
    expect(body.sent).toBe(0);
    expect(String(body.paused)).toContain("Daily user sending limit exceeded");
    expect(sends()).toHaveLength(1);
    expect(patched("outreach_state")[0].body!.paused).toContain("did not go");
    expect(patched("leads")).toHaveLength(0);
  });
  test("while stopped, nothing is sent", async () => {
    withLeads([draft("1")]);
    world.rows.outreach_state = [{ auto: true, paused: "The email to Biz 9 bounced." }];
    const body = (await (await send.GET(cron("leads-send"))).json()) as Json;
    expect(body.paused).toBe("The email to Biz 9 bounced.");
    expect(sends()).toHaveLength(0);
  });
  test("a bounce stops sending and marks the address never to be written to again", async () => {
    withLeads([draft("1")], [{ id: "old", email: "gone@biz.example", business: "Gone Biz", sent_at: "2026-12-09T18:00:00Z" }]);
    world.bounces = [{ failed_email: "Gone@biz.example", bounce_message_id: "m", bounce_time_iso: "2026-12-09T18:01:00Z", reason_snippet: "Address not found" }];
    const body = (await (await send.GET(cron("leads-send"))).json()) as Json;
    expect(String(body.paused)).toContain("Gone Biz bounced");
    expect(sends()).toHaveLength(0);
    expect(patched("leads")[0].body).toMatchObject({ do_not_contact: true });
  });
  test("a draft with no sign-off, or one that says the sender did something, is held and not sent", async () => {
    withLeads([draft("1", { draft_body: "Hi,\n\nWho runs the site?" }), draft("2", { draft_body: `Hi,\n\nI was looking at your site on my phone.\n\n${SIGNED}` }), draft("3")]);
    const body = (await (await send.GET(cron("leads-send"))).json()) as Json;
    expect(body.sent).toBe(1);
    expect(body.held).toEqual(["Biz 1", "Biz 2"]);
    expect(sends().map((c) => c.body!.to)).toEqual(["3@biz.example"]);
    expect(patched("leads").filter((c) => c.body!.approved_at === null)).toHaveLength(2);
  });
  test("a dry run lists what would go and sends nothing", async () => {
    withLeads([draft("1")]);
    const body = (await (await send.GET(new Request("http://site/api/cron/leads-send?dry=1", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }))).json()) as { due: Json[] };
    expect(body.due.map((d) => d.to)).toEqual(["1@biz.example"]);
    expect(world.calls.filter((c) => c.url.includes("b2b.example"))).toHaveLength(0);
  });
});
