/**
 * leads.test.ts. Messages from the contact form, and businesses found to write to.
 *
 *   bun test
 *
 * The model, the database and other people's websites are replaced by one fake `fetch`. What is checked:
 * who may use each door, that a real enquiry is never dropped, that only what was read on a site is passed
 * on as fact, and that nothing private can be fetched.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";

process.env.EMAIL_HMAC_SECRET = "x".repeat(40);
process.env.LEADS_INBOUND_SECRET = "s".repeat(40);
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.ANTHROPIC_API_KEY = "sk-ant-fake";

type Json = Record<string, unknown>;
type Call = { method: string; url: string; body: Json | null };

const world = {
  calls: [] as Call[],
  /** What the model answers with, as text. */
  modelText: "",
  modelStatus: 200,
  /** The rank of whoever the sign-in token belongs to. null means the token is not valid. */
  rank: 99 as number | null,
  /** Pages of the websites that exist, by address. */
  pages: {} as Record<string, string>,
  dbFail: false,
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
  if (url.startsWith("https://db.example/auth/v1/user")) return world.rank === null ? json({}, 401) : json({ id: "22222222-2222-4222-8222-222222222222" });
  if (url.startsWith("https://db.example/rest/v1/employee")) return json([{ username: "ali", role: "x", role_rank: world.rank }]);
  if (url.startsWith("https://db.example/rest/v1/")) return world.dbFail ? json({ message: "relation does not exist" }, 404) : json([{}], 201);
  if (url.includes("api.anthropic.com")) return world.modelStatus === 200 ? json({ content: [{ type: "text", text: world.modelText }], stop_reason: "end_turn" }) : json({ error: { message: "overloaded" } }, world.modelStatus);
  if (url in world.pages) return new Response(world.pages[url], { status: 200, headers: { "content-type": "text/html" } });
  return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
};

let route: { POST: (r: Request) => Promise<Response> };
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/leads/[action]/route");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], modelText: "", modelStatus: 200, rank: 99, pages: {}, dbFail: false });
});

const MESSAGE = { name: "Dana Reyes", email: "dana@northwind.example", company: "Northwind Dental", service: "Website Development", budget: "$5k to $10k", details: "We need a new site with online booking for our two offices before spring." };
const saved = () => world.calls.filter((c) => c.method === "POST" && c.url.includes("/rest/v1/leads"));
const told = () => world.calls.filter((c) => c.method === "POST" && c.url.includes("/rest/v1/notifications"));

/**
 * Posts a contact-form message the way the public website does.
 * @param body The message.
 * @param secret The shared secret; pass a wrong one to check the door.
 */
const inbound = async (body: unknown, secret = process.env.LEADS_INBOUND_SECRET!) => {
  const r = await route.POST(new Request("http://site/api/leads/inbound", { method: "POST", headers: { "content-type": "application/json", "x-leads-secret": secret }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Json };
};

/**
 * Calls find or research the way the desktop app does.
 * @param action "find" or "research".
 * @param body The JSON body.
 * @param token The sign-in token, or null to send none.
 */
const asFounder = async (action: string, body: unknown, token: string | null = "t") => {
  const raw = JSON.stringify(body);
  const timestamp = new Date().toISOString();
  const sig = createHmac("sha256", process.env.EMAIL_HMAC_SECRET!).update(`${timestamp}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
  const r = await route.POST(new Request(`http://site/api/leads/${action}`, { method: "POST", headers: { authorization: `Bearer ${sig}`, timestamp, "content-type": "application/json", ...(token ? { "x-user-token": token } : {}) }, body: raw }));
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
};

describe("a message from the contact form", () => {
  test("without the shared secret nothing is read or saved", async () => {
    expect((await inbound(MESSAGE, "w".repeat(40))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });

  test("a possible client is saved as a lead and the founders are told", async () => {
    world.modelText = '{"kind":"lead","summary":"Wants a new site with online booking for two dental offices."}';
    const { status, body } = await inbound(MESSAGE);
    expect(status).toBe(200);
    expect(body.kind).toBe("lead");
    expect(saved()[0].body).toMatchObject({ source: "contact_form", kind: "lead", stage: "new", business: "Northwind Dental", contact_name: "Dana Reyes", email: "dana@northwind.example", domain: "northwind.example" });
    expect(String(saved()[0].body!.why)).toContain("online booking");
    expect(told()).toHaveLength(1);
  });

  test("a job seeker or spam is saved under its kind and nobody is told", async () => {
    world.modelText = '{"kind":"job","summary":"Looking for a frontend internship."}';
    expect((await inbound({ ...MESSAGE, details: "I am a developer looking for an internship at your studio." })).body.kind).toBe("job");
    world.modelText = '{"kind":"spam","summary":"Selling backlinks."}';
    expect((await inbound({ ...MESSAGE, details: "Buy 500 backlinks for your site today." })).body.kind).toBe("spam");
    expect(saved().map((c) => c.body!.kind)).toEqual(["job", "spam"]);
    expect(told()).toHaveLength(0);
  });

  test("when the model cannot be asked, the message is kept as a lead", async () => {
    world.modelStatus = 529;
    expect((await inbound(MESSAGE)).body.kind).toBe("lead");
    expect(saved()).toHaveLength(1);
  });

  test("a message with no address or no text is refused, and a database failure is reported", async () => {
    expect((await inbound({ ...MESSAGE, email: "not-an-address" })).status).toBe(400);
    expect((await inbound({ ...MESSAGE, details: "" })).status).toBe(400);
    world.dbFail = true;
    world.modelText = '{"kind":"lead","summary":"x"}';
    expect((await inbound(MESSAGE)).status).toBe(502);
  });
});

describe("finding businesses", () => {
  test("only a signed-in founder may search", async () => {
    expect((await asFounder("find", { niche: "dentists", city: "San Jose" }, null)).status).toBe(401);
    world.rank = 40;
    expect((await asFounder("find", { niche: "dentists", city: "San Jose" })).status).toBe(403);
    expect(world.calls.filter((c) => c.url.includes("anthropic"))).toHaveLength(0);
  });

  test("returns businesses with their own sites, without directories, repeats or ones already known", async () => {
    world.modelText = JSON.stringify({ businesses: [{ name: "Aster Dental", website: "https://www.asterdental.example/about", about: "Family dentist." }, { name: "Yelp page", website: "https://www.yelp.com/biz/x", about: "" }, { name: "Aster again", website: "asterdental.example", about: "" }, { name: "Known", website: "https://known.example", about: "" }, { name: "Bright Smiles", website: "brightsmiles.example", about: "Cosmetic dentist." }] });
    const { status, body } = await asFounder("find", { niche: "dentists", city: "San Jose", count: 5, exclude: ["known.example"] });
    expect(status).toBe(200);
    expect(body.businesses).toEqual([{ name: "Aster Dental", website: "https://asterdental.example", about: "Family dentist." }, { name: "Bright Smiles", website: "https://brightsmiles.example", about: "Cosmetic dentist." }]);
    const asked = world.calls.find((c) => c.url.includes("anthropic"))!.body!;
    expect((asked.tools as Json[])[0]).toMatchObject({ type: "web_search_20250305", max_uses: 4 });
  });
});

describe("researching one business", () => {
  const SENDER = { name: "Ali", services: "Websites, online ordering and booking, and redesigns for local businesses.", proof: ["23 sites shipped"], address: "San Jose, CA" };
  const DRAFT = '{"about":"A family dental office in San Jose.","contactName":"","why":"Your site is not set up for phones.","idea":"Rebuild the site so patients can book from a phone.","subject":"Aster Dental on phones","body":"Hi team...","followUpSubject":"Following up","followUpBody":"One more thought..."}';

  test("reads the site, finds the address on the contact page, and passes only what it read as signals", async () => {
    world.pages["https://asterdental.example/"] = `<html><head><title>Aster Dental</title></head><body><a href="/contact-us">Contact</a><p>${"Family dentistry for every age, with gentle cleanings and checkups. ".repeat(8)}We also build sites with GoDaddy in mind.</p><footer><span>©</span> <span>2019</span> Aster Dental <img src="logo@2x.png"></footer></body></html>`;
    world.pages["https://asterdental.example/contact-us"] = '<a href="mailto:Hello@AsterDental.example?subject=Hi">Email us</a> or info@gmail.example';
    world.modelText = DRAFT;
    const { status, body } = await asFounder("research", { name: "Aster Dental", website: "asterdental.example", sender: SENDER });
    expect(status).toBe(200);
    const r = body.result as Json;
    expect(r.email).toBe("hello@asterdental.example");
    // A link to a contact page is a way in, and a builder named in the text is not the builder.
    expect(r.signals).toEqual({ mobileReady: false, secure: true, copyrightYear: 2019, builder: null, canActOnline: true, thin: false });
    expect(r.why).toBe("Your site is not set up for phones.");
    const facts = JSON.parse(String((world.calls.find((c) => c.url.includes("anthropic"))!.body!.messages as Json[])[0].content)) as Json;
    // The model is handed only what was checked, and what the studio does. It is never handed an offer to repeat.
    expect(facts.findings).toEqual(["The home page has no mobile viewport setting, so it is not set up for phones.", "The home page shows no customer reviews or testimonials."]);
    expect(r.findings).toEqual(facts.findings);
    expect(r.idea).toBe("Rebuild the site so patients can book from a phone.");
    expect((facts.studio as Json).services).toBe(SENDER.services);
    expect((facts.sender as Json).proof).toEqual(["23 sites shipped"]);
  });

  test("without a real line on what the studio does, no site is read", async () => {
    const { status, body } = await asFounder("research", { name: "Aster Dental", website: "asterdental.example", sender: { ...SENDER, services: "f" } });
    expect(status).toBe(400);
    expect(String(body.error)).toContain("what the studio does");
    expect(world.calls.filter((c) => c.url.includes("asterdental") || c.url.includes("anthropic"))).toHaveLength(0);
  });

  test("a page with almost no text, as a site drawn by scripts has, yields no claim at all", async () => {
    world.pages["https://spa.example/"] = '<html><head><title>App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
    world.modelText = DRAFT;
    const { body } = await asFounder("research", { name: "Spa", website: "spa.example", sender: SENDER });
    expect((body.result as Json).signals).toEqual({ mobileReady: true, secure: true, copyrightYear: null, builder: null, canActOnline: true, thin: true });
    // Nothing was found, so there is no email, whatever the model wrote.
    expect(body.result).toMatchObject({ findings: [], why: "", idea: "", subject: "", body: "" });
  });

  test("finds a menu that is a PDF, ordering through a delivery app, and a personal contact address", async () => {
    world.pages["https://toast.example/"] = `<html><head><meta name="viewport" content="width=device-width"></head><body><p>${"Brunch all day at our two locations, with fresh pastries and coffee. ".repeat(8)}</p><a href="/files/brunch-menu.pdf">Our <b>Menu</b></a><a href="https://www.doordash.com/store/toast">Order online</a><a href="mailto:toastcafe@gmail.com">Email</a><footer>© 2026 Toast</footer></body></html>`;
    world.modelText = DRAFT;
    const { body } = await asFounder("research", { name: "Toast", website: "toast.example", sender: SENDER });
    // The strongest two only: the delivery app's share and the personal address rank below them.
    expect((body.result as Json).findings).toEqual(["The menu opens as a PDF file, which is hard to read on a phone.", "The home page shows no customer reviews or testimonials."]);
  });

  test("a page with no form, booking tool or contact link has no way in", async () => {
    world.pages["https://bare.example/"] = `<html><head><meta name="viewport" content="width=device-width"></head><body><p>${"We fix bicycles of every kind in our shop on Main Street. ".repeat(10)}</p><a href="/about">About</a></body></html>`;
    world.modelText = DRAFT;
    const { body } = await asFounder("research", { name: "Bare", website: "bare.example", sender: SENDER });
    expect((body.result as Json).signals).toMatchObject({ mobileReady: true, canActOnline: false, thin: false });
  });

  test("a site that cannot be opened, or an address on a private network, is refused and never fetched", async () => {
    expect((await asFounder("research", { name: "Gone", website: "gone.example", sender: SENDER })).status).toBe(502);
    world.calls = [];
    for (const website of ["http://localhost:3000", "http://192.168.1.10", "http://intranet", "http://db.internal"]) expect((await asFounder("research", { name: "X", website, sender: SENDER })).status).toBe(502);
    expect(world.calls.filter((c) => !c.url.startsWith("https://db.example"))).toHaveLength(0);
  });

  test("a redirect to a private address is not followed", async () => {
    globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      if (url.startsWith("https://sneaky.example")) return new Response("", { status: 302, headers: { location: "http://localhost/admin" } });
      return fakeFetch(input, init);
    }) as typeof fetch;
    expect((await asFounder("research", { name: "Sneaky", website: "sneaky.example", sender: SENDER })).status).toBe(502);
    expect(world.calls.filter((c) => c.url.includes("localhost"))).toHaveLength(0);
  });
});

describe("the one offer, and the phone number", () => {
  const base = { mobileReady: true, secure: true, copyrightYear: null, builder: null, canActOnline: true, thin: false };
  test("a business with something found on its site is written to about the plan, and one with nothing is not", async () => {
    const lib = await import("../src/lib/leads");
    expect(lib.offerFor(base, [])).toBeNull();
    expect(lib.offerFor({ ...base, thin: true }, ["x"])).toBeNull();
    expect(lib.offerFor({ ...base, mobileReady: false }, ["x"])).toBe("plan");
    expect(lib.OFFER_KEYS).toEqual(["plan"]);
  });
  test("phone numbers are read off the page, the one in a tel link first, each once", async () => {
    const lib = await import("../src/lib/leads");
    expect(lib.phonesIn('<p>Call 408.555.0134 or (408) 555-0199</p><a href="tel:+14085550199">Call</a><script>var x = "408-555-0100";</script>')).toEqual(["(408) 555-0199", "(408) 555-0134"]);
    expect(lib.phonesIn("<p>Order 1234567890123, est. 1998-2024, zip 95112</p>")).toEqual([]);
  });
});

describe("the sign-off", () => {
  const sender = { name: "Ali Alibrahimi, Atlas Studio", address: "1060 Lincoln Ave, Suite 20 #1202, San Jose, CA 95125, United States" };
  test("puts the name, the postal address and the way out under every body", async () => {
    const { signed, OPT_OUT } = await import("../src/lib/leads");
    expect(signed("Hi Dalux,\n\nDo you manage the site yourself?", sender)).toBe(`Hi Dalux,\n\nDo you manage the site yourself?\n\n${sender.name}\n${sender.address}\n\n${OPT_OUT}`);
  });
  test("never signs twice when the writer signed anyway, and signs nothing when nothing was written", async () => {
    const { signed } = await import("../src/lib/leads");
    const out = signed(`A question?\n\n${sender.name}\n${sender.address}\n`, sender);
    expect(out.split(sender.name)).toHaveLength(2);
    expect(out.split(sender.address)).toHaveLength(2);
    expect(signed("  ", sender)).toBe("");
  });
});

describe("what an email is written from, and what may never go out", () => {
  const sender = { name: "Ali Alibrahimi, Atlas Studio", address: "1060 Lincoln Ave, Suite 20 #1202, San Jose, CA 95125, United States" };
  const words = `<p>${"We haul away furniture, appliances and yard waste across San Jose. ".repeat(8)}</p>`;
  const base = { mobileReady: true, secure: true, copyrightYear: null, builder: null, canActOnline: true, thin: false };
  test("findings are ranked by what costs the business jobs, and a personal address comes last", async () => {
    const { findingsOf, leading } = await import("../src/lib/leads");
    const all = findingsOf(`<html>${words}<footer>© 2019</footer></html>`, { ...base, canActOnline: false, mobileReady: false, copyrightYear: 2019, builder: "Wix" }, ["haulit@gmail.com"], new Date("2026-12-10"));
    expect(all.map((f) => f.split(" ").slice(0, 6).join(" "))).toEqual(["The home page has no form,", "The home page has no mobile", "The home page shows no customer", "The footer still shows the year", "The site is built on Wix,", "The contact address on the site"]);
    // One email names two things at most, the strongest two.
    expect(leading(all)).toEqual(all.slice(0, 2));
    // An old footer year, a template builder or a personal address is not a reason to write.
    expect(leading(all.slice(3))).toEqual([]);
    expect(leading([all[2], all[5]])).toEqual([all[2]]);
    // A page that shows reviews, or has a way to ask for a quote, is not said to lack them.
    expect(findingsOf(`<html>${words}<a href="/quote">Get a quote</a><h2>Reviews</h2></html>`, base, [], new Date("2026-12-10"))).toEqual([]);
  });
  test("a draft with no sign-off, no postal address or no way out fails", async () => {
    const { draftFaults, signed, OPT_OUT } = await import("../src/lib/leads");
    const written = "Hi Dalux,\n\nOn a phone, your home page has no way to ask for a price.\n\nDo you manage the site yourself?";
    expect(draftFaults(signed(written, sender), sender)).toEqual([]);
    expect(draftFaults(written, sender)).toEqual(["no sign-off", "no postal address", "no line on how to stop these emails"]);
    expect(draftFaults(`${written}\n\n${sender.name}\n\n${OPT_OUT}`, sender)).toEqual(["no postal address"]);
    expect(draftFaults(signed(written, { ...sender, address: "" }), { ...sender, address: "" })).toEqual(["no postal address"]);
  });
  test("a draft that mentions anything outside the plan fails", async () => {
    const { draftFaults, signed } = await import("../src/lib/leads");
    const bad = ["It would also include a professional email on your own domain.", "I'd set up a mailbox for you.", "I'd set up an email address on your domain.", "I can run Google Ads for you too.", "That includes an SEO package.", "I'd also design a new logo."];
    for (const line of bad) expect(draftFaults(signed(`Hi,\n\n${line}`, sender), sender).some((f) => f.startsWith("mentions"))).toBe(true);
    // What the plan does list, and a finding about their address, are fine.
    expect(draftFaults(signed("Hi,\n\nYour contact email is a Gmail address. The plan is $199 a month, no setup fee: hosting, edits, a quote request form and review requests.", sender), sender)).toEqual([]);
  });
});

describe("a faulty draft is not kept", () => {
  test("a draft that offers a mailbox comes back with no email written and says why", async () => {
    const SENDER = { name: "Ali Alibrahimi, Atlas Studio", services: "Websites built and run for local businesses.", proof: [], address: "1060 Lincoln Ave, San Jose, CA 95125", plan: "A site as a subscription: $199 a month, no setup fee." };
    world.pages["https://bisonhaul.example/"] = `<html><body><p>${"Bison hauls junk, furniture and yard waste in San Jose. ".repeat(10)}</p><a href="mailto:bisonhaul@gmail.com">Email</a></body></html>`;
    world.modelText = '{"about":"A junk hauler.","contactName":"","why":"No way to ask for a quote on the home page.","idea":"A quote form.","subject":"Bison Haul site","body":"Hi Bison,\\n\\nI would set up a professional email on your own domain.\\n\\nWho runs the site?","followUpSubject":"One thought","followUpBody":"A quote form would help."}';
    const { status, body } = await asFounder("research", { name: "Bison Haul", website: "bisonhaul.example", sender: SENDER });
    expect(status).toBe(200);
    const r = body.result as Json;
    expect(r.body).toBe("");
    expect(r.subject).toBe("");
    expect((r.faults as string[]).join(" ")).toContain("email address or mailbox");
    // The same draft without the mailbox is kept, signed and with the way out.
    world.modelText = world.modelText.replace("I would set up a professional email on your own domain.", "On a phone there is no way to ask for a price.");
    const again = (await asFounder("research", { name: "Bison Haul", website: "bisonhaul.example", sender: SENDER })).body.result as Json;
    expect(again.faults).toEqual([]);
    expect(String(again.body)).toContain("Ali Alibrahimi, Atlas Studio\n1060 Lincoln Ave, San Jose, CA 95125");
  });
});

describe("the footer year", () => {
  test("a range of years counts as its last year, however the dash is written", async () => {
    const { signalsOf } = await import("../src/lib/leads");
    const page = (footer: string) => `<html><body><p>${"We haul junk across San Jose and the South Bay every day. ".repeat(10)}</p><footer>${footer}</footer></body></html>`;
    for (const f of ["© 2024 – 2026 Bison", "&copy; 2024 &#8211; 2026 Bison", "© 2024 &ndash; 2026", "Copyright 2024-2026", "© 2024 to 2026"]) expect(signalsOf(page(f), "https://x.example").copyrightYear).toBe(2026);
    expect(signalsOf(page("© 2019 Aster"), "https://x.example").copyrightYear).toBe(2019);
  });
});

describe("only what the site shows", () => {
  const sender = { name: "Ali Alibrahimi, Atlas Studio", address: "1060 Lincoln Ave, Suite 20 #1202, San Jose, CA 95125, United States" };
  test("a draft that says the sender read, visited or tested something fails", async () => {
    const { draftFaults, signed } = await import("../src/lib/leads");
    const claims = ["I was reading your cleanout pages on my phone.", "I was looking at your site.", "I visited your home page.", "I checked out your booking page.", "On my phone, the menu is hard to read.", "When I looked, there was no quote form.", "I've been going through your services page."];
    for (const line of claims) expect(draftFaults(signed(`Hi,\n\n${line}`, sender), sender)).toContain("says the sender did something that was not done");
    expect(draftFaults(signed("Hi Dalux,\n\nYour home page has no way to ask for a quote: the only options are a phone number and an email address.\n\nI build and run sites for local businesses.\n\nWho looks after the site today?", sender), sender)).toEqual([]);
  });
  test("a business is named from its own page", async () => {
    const { siteName } = await import("../src/lib/leads");
    expect(siteName('<meta property="og:site_name" content="Dalux Junk Removal &amp; Hauling">', "daluxjunkremovalandhauling.com")).toBe("Dalux Junk Removal & Hauling");
    expect(siteName("<title>Junk Removal San Jose, CA | Bison Junk Removal</title>", "bisonjunk.com")).toBe("Bison Junk Removal");
    expect(siteName("<title>Landscaper San Jose | Design-Build 38+ Years | JPM Landscape</title>", "jpmlandscape.com")).toBe("JPM Landscape");
    expect(siteName("<title>Home</title>", "example-haul.com")).toBe("example-haul.com");
  });
});
