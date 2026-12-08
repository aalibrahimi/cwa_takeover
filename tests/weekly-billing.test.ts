/**
 * weekly-billing.test.ts. The Friday job that bills clients on its own.
 *
 *   bun test
 *
 * Stripe, the database and the mail service are replaced by one fake `fetch`, so nothing here touches a
 * real account. What is checked is what money depends on: who may start a run, that the invoice is for
 * exactly the unbilled hours, that hours are marked once, that one email goes out, and that nothing is sent
 * when a step fails.
 *
 * A change that flips one of these assertions changes how clients are charged. Treat a failure as a
 * decision to make, not a test to update.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";

process.env.CRON_SECRET = "c".repeat(32);
process.env.EMAIL_HMAC_SECRET = "x".repeat(40);
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.RESEND_API_KEY = "re_fake";
process.env.ANTHROPIC_API_KEY = "sk-ant-fake";

type Json = Record<string, unknown>;
type Call = { method: string; url: string; body: Json | null; raw: string };

const CLIENT: Json = { id: "11111111-1111-4111-8111-111111111111", name: "Revora", status: "active", contact_name: "Ibrahim", contact_email: "ibrahim@example.com", hourly_rate_cents: 3500, company: "CodeWithAli", auto_billing: true };
const entry = (id: string, date: string, minutes: number, description = "Work") => ({ id, date, duration_minutes: minutes, description, is_billable: true, invoice_id: null });

/** What the stand-ins hold and answer with. Reset before every test. */
const world = {
  calls: [] as Call[],
  clients: [] as Json[],
  entries: [] as Json[],
  /** The day of the client's last handled run (YYYY-MM-DD), or null. */
  lastRun: null as string | null,
  /** How many entries a "mark as billed" call reports. null means all that were asked for. */
  marked: null as number | null,
  mailFail: false,
  stripeFail: false,
  invoice: null as Json | null,
  /** What the model stand-in answers with, as text, and with which status. */
  modelText: "",
  modelStatus: 200,
  /** The client's last failed run that raised an invoice, for a retry. */
  failedRun: null as Json | null,
  /** Whether that invoice has gone out since. */
  sentSince: false,
  /** The rank of whoever the sign-in token belongs to. null means the token is not a valid sign-in. */
  rank: 99 as number | null,
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init.method ?? "GET";
  const raw = init.body ? String(init.body) : "";
  let body: Json | null = null;
  try {
    body = raw ? (JSON.parse(raw) as Json) : null;
  } catch {
    /* form-encoded (Stripe): keep raw */
  }
  world.calls.push({ method, url, body, raw });
  if (url.startsWith("https://db.example/rest/v1/")) {
    const table = url.slice("https://db.example/rest/v1/".length).split("?")[0];
    if (method === "GET" && table === "client_accounts") return json(world.clients);
    if (method === "GET" && table === "billing_runs" && url.includes("status=eq.failed")) return json(world.failedRun ? [world.failedRun] : []);
    if (method === "GET" && table === "billing_runs" && url.includes("status=eq.sent")) return json(world.sentSince ? [{ id: "r" }] : []);
    if (method === "GET" && table === "billing_runs") return json(world.lastRun ? [{ period_end: world.lastRun }] : []);
    if (method === "GET" && table === "employee" && url.includes("supa_id=eq.")) return json([{ username: "ali", role: "Engineer", role_rank: world.rank }]);
    if (method === "GET" && table === "employee") return json([{ email: "Ali@example.com" }, { email: "hanif@example.com" }, { email: null }]);
    if (method === "GET" && table === "time_entries") return json(world.entries);
    if (method === "GET" && table === "invoices") return json(world.invoice ? [world.invoice] : []);
    if (method === "POST" && table === "invoices") {
      world.invoice = { ...body, invoice_id: 77, payment_ref: null, payment_link_id: null, payment_link_url: null, payment_link_amount_cents: null };
      return json([world.invoice], 201);
    }
    if (method === "PATCH" && table === "time_entries") {
      const ids = decodeURIComponent(url).match(/id=in\.\(([^)]*)\)/)![1].split(",");
      return json(ids.slice(0, world.marked ?? ids.length).map((id) => ({ id })));
    }
    if (method === "PATCH" && table === "invoices") return json([{ invoice_id: 77 }]);
    if (method === "DELETE") return json([{ invoice_id: 77 }]);
    return json([{}], 201);
  }
  if (url.startsWith("https://db.example/auth/v1/user")) return world.rank === null ? json({ message: "bad token" }, 401) : json({ id: "22222222-2222-4222-8222-222222222222" });
  if (url.includes("api.anthropic.com")) return world.modelStatus === 200 ? json({ content: [{ type: "text", text: world.modelText }] }) : json({ error: { message: "overloaded" } }, world.modelStatus);
  if (url.includes("api.stripe.com") && world.stripeFail) return json({ error: { message: "card network down" } }, 500);
  if (url.endsWith("/prices")) return json({ id: "price_1" });
  if (url.endsWith("/payment_links")) return json({ id: "plink_1", url: "https://buy.stripe.com/test_1" });
  if (url.includes("api.resend.com")) return world.mailFail ? json({ name: "validation_error", message: "nope" }, 422) : json({ id: "em_1" });
  return json({ error: { message: `unexpected ${url}` } }, 500);
};

let route: { GET: (r: Request) => Promise<Response> };
let appRoute: { POST: (r: Request) => Promise<Response> };
let nowRoute: { POST: (r: Request) => Promise<Response> };
/** Today in Pacific time, the way the job names the period. */
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
/** A day some days before today, YYYY-MM-DD. */
const daysBefore = (n: number) => new Date(new Date(`${TODAY}T12:00:00Z`).getTime() - n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/cron/weekly-billing/route");
  appRoute = await import("../src/app/api/billing/run/route");
  nowRoute = await import("../src/app/api/billing/now/route");
});

beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], clients: [{ ...CLIENT }], entries: [entry("a", "2026-11-24", 183, "Booking calendar"), entry("b", "2026-11-25", 100, "Rate import fix")], lastRun: null, marked: null, mailFail: false, stripeFail: false, invoice: null, failedRun: null, sentSince: false, rank: 99, modelText: '{"paragraphs":["We polished the booking calendar and fixed the rate import."]}', modelStatus: 200 });
});

/**
 * Calls the job with the cron secret. With no query it is forced, so these tests do not depend on the hour
 * they are run at; "the hour it runs" below checks the unforced call Vercel Cron makes.
 * @param query Anything after the path ("?dry=1").
 * @param secret The bearer secret; pass a wrong one to check the door.
 */
const run = async (query = "?force=1", secret = process.env.CRON_SECRET!) => {
  const r = await route.GET(new Request(`http://site/api/cron/weekly-billing${query}`, { headers: { authorization: `Bearer ${secret}` } }));
  return { status: r.status, body: (await r.json()) as { results?: Json[]; error?: string } };
};
/** Everything written, apart from the one row in job_runs that says the job ran: that row changes nothing for any client. */
const writes = () => world.calls.filter((c) => c.method !== "GET" && !c.url.includes("/job_runs"));
/** Emails sent to an address. */
const mailsTo = (address: string) => world.calls.filter((c) => c.url.includes("api.resend.com") && (c.body?.to as string[] | undefined)?.includes(address));
const to = (part: string, method?: string) => world.calls.filter((c) => c.url.includes(part) && (!method || c.method === method));

describe("the hour it runs", () => {
  afterEach(() => setSystemTime());
  /** Calls the job exactly as Vercel Cron does: no query. */
  const cron = async () => {
    const r = await route.GET(new Request("http://site/api/cron/weekly-billing", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }));
    return (await r.json()) as { results?: Json[]; skipped?: string };
  };

  test("3 PM Pacific is 23:00 UTC in winter and 22:00 UTC in summer", async () => {
    const { nextBillingRun, isBillingHour } = await import("../src/lib/billing/rules");
    expect(nextBillingRun(new Date("2026-11-30T20:00:00Z")).toISOString()).toBe("2026-12-04T23:00:00.000Z");
    expect(nextBillingRun(new Date("2026-07-06T20:00:00Z")).toISOString()).toBe("2026-07-10T22:00:00.000Z");
    // On the Friday itself: before 3 PM it is today's, from 3 PM it is next week's.
    expect(nextBillingRun(new Date("2026-12-04T22:59:00Z")).toISOString()).toBe("2026-12-04T23:00:00.000Z");
    expect(nextBillingRun(new Date("2026-12-04T23:00:00Z")).toISOString()).toBe("2026-12-11T23:00:00.000Z");
    // The week the clocks change, the run is still at 3 PM.
    expect(nextBillingRun(new Date("2027-03-12T23:30:00Z")).toISOString()).toBe("2027-03-19T22:00:00.000Z");
    expect(isBillingHour(new Date("2026-12-04T23:20:00Z"))).toBe(true);
    expect(isBillingHour(new Date("2026-12-04T22:20:00Z"))).toBe(false);
    expect(isBillingHour(new Date("2026-07-10T22:20:00Z"))).toBe(true);
    expect(isBillingHour(new Date("2026-07-10T23:20:00Z"))).toBe(false);
    expect(isBillingHour(new Date("2026-12-03T23:20:00Z"))).toBe(false);
  });

  test("the schedule entry that is not 3 PM Pacific does nothing at all", async () => {
    setSystemTime(new Date("2026-12-04T22:10:00Z"));
    const out = await cron();
    expect(out.skipped).toBeTruthy();
    expect(world.calls).toHaveLength(0);
  });

  test("the one that is 3 PM Pacific bills", async () => {
    setSystemTime(new Date("2026-12-04T23:10:00Z"));
    const out = await cron();
    expect(out.results?.[0]).toMatchObject({ status: "sent", invoiceId: 77 });
  });
});

describe("who may start a run", () => {
  test("no secret, or a wrong one, is refused and nothing is read", async () => {
    expect((await run("", "wrong".repeat(8))).status).toBe(401);
    expect((await route.GET(new Request("http://site/api/cron/weekly-billing"))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });
});

describe("a normal week", () => {
  test("raises one invoice for exactly the unbilled hours, at the client's rate", async () => {
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body.results![0]).toMatchObject({ client: "Revora", status: "sent", invoiceId: 77, minutes: 283, amountCents: 16520 });
    const [made] = to("/invoices", "POST");
    expect(made.body).toMatchObject({ subtotal: 165.2, outcome: 165.2, status: "pending", client_email: "ibrahim@example.com", client_account_id: CLIENT.id, invoice_title: "Revora, Nov 24 to Nov 25" });
    expect((made.body!.line_items as Json[])[0]).toMatchObject({ qty: 4.72, price: 35, total: 165.2 });
  });

  test("marks those hours, and only hours that are still unbilled", async () => {
    await run();
    const [mark] = to("/time_entries", "PATCH");
    expect(decodeURIComponent(mark.url)).toContain("id=in.(a,b)");
    expect(mark.url).toContain("invoice_id=is.null");
    expect(mark.body).toEqual({ invoice_id: 77 });
  });

  test("charges the invoice's amount through Stripe", async () => {
    await run();
    expect(to("/prices")[0].raw).toContain("unit_amount=16520");
  });

  test("sends one email to the client, with a PDF and the work it covers", async () => {
    await run();
    const mails = mailsTo("ibrahim@example.com");
    expect(mails).toHaveLength(1);
    expect(String(mails[0].body!.text)).toContain("We polished the booking calendar");
    const mail = mails[0].body!;
    expect(mail.to).toEqual(["ibrahim@example.com"]);
    // The founders get a blind copy of every invoice the job sends.
    expect(mail.bcc).toEqual(["ali@example.com", "hanif@example.com"]);
    expect(mail.from).toBe("CodeWithAli <mailer@codewithali.com>");
    // The client reads a written account of the work, not the log: no day-by-day lines and no time per entry.
    // The total time is given once, under it. (Ali's decision, Dec 1 2026: clients never see the entries themselves.)
    expect(String(mail.text)).toContain("What this covers:\nWe polished the booking calendar and fixed the rate import.\n");
    // (The invoice's own period, "Nov 24 to Nov 25", still stands in its title. No line of work carries a day.)
    expect(String(mail.text)).not.toMatch(/^\s*Nov 2[45]\s/m);
    expect(String(mail.text)).not.toContain("Booking calendar\n");
    expect(String(mail.text)).not.toContain("3 h 3 min");
    expect(String(mail.text)).toContain("Total time worked: 4 h 43 min");
    expect(String(mail.text)).toContain("https://buy.stripe.com/test_1");
    const file = (mail.attachments as { filename: string; content: string }[])[0];
    expect(file.filename).toBe("Invoice-77.pdf");
    expect(Buffer.from(file.content, "base64").subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  test("records the run and puts it on the client's timeline", async () => {
    await run();
    expect(to("/billing_runs", "POST")[0].body).toMatchObject({ status: "sent", invoice_id: 77, minutes: 283, amount_cents: 16520 });
    expect(to("/client_activity", "POST")[0].body).toMatchObject({ type: "invoice", actor_name: "Automatic billing" });
  });
});

describe("when there is nothing to do", () => {
  test("no billable hours: no invoice, no email, recorded as nothing", async () => {
    world.entries = [];
    const { body } = await run();
    expect(body.results![0].status).toBe("nothing");
    expect(to("/invoices", "POST")).toHaveLength(0);
    expect(mailsTo("ibrahim@example.com")).toHaveLength(0);
    expect(to("/billing_runs", "POST")[0].body).toMatchObject({ status: "nothing" });
  });

  test("already billed for this period: nothing is written at all", async () => {
    world.lastRun = TODAY;
    const { body } = await run();
    expect(body.results![0].status).toBe("already");
    expect(writes()).toHaveLength(0);
  });

  test("no rate, no email or not active: skipped with the reason, no invoice", async () => {
    world.clients = [{ ...CLIENT, hourly_rate_cents: null, contact_email: null, status: "paused" }];
    const { body } = await run();
    expect(body.results![0].status).toBe("skipped");
    expect(String(body.results![0].detail)).toContain("No hourly rate");
    expect(to("/invoices", "POST")).toHaveLength(0);
  });

  test("a dry run works out the total and changes nothing", async () => {
    const { body } = await run("?dry=1");
    expect(body.results![0]).toMatchObject({ status: "would_send", minutes: 283, amountCents: 16520 });
    expect(writes()).toHaveLength(0);
  });
});

describe("when a step fails", () => {
  test("the email is refused: the invoice stays, the run is recorded as failed, nothing is retried", async () => {
    world.mailFail = true;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    expect(String(body.results![0].detail)).toContain("Invoice #77");
    expect(mailsTo("ibrahim@example.com")).toHaveLength(1);
    expect(to("/billing_runs", "POST")[0].body).toMatchObject({ status: "failed", invoice_id: 77 });
    expect(to("/client_activity", "POST")).toHaveLength(0);
  });

  test("Stripe is down: no email goes out without a way to pay", async () => {
    world.stripeFail = true;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    expect(mailsTo("ibrahim@example.com")).toHaveLength(0);
  });

  test("the hours were billed by something else first: the empty invoice is removed and nothing is sent", async () => {
    world.marked = 0;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    expect(to("/invoices", "DELETE")).toHaveLength(1);
    expect(to("api.stripe.com")).toHaveLength(0);
    expect(mailsTo("ibrahim@example.com")).toHaveLength(0);
  });

  test("only some hours could be marked: nothing is sent, and the invoice is left for a person to check", async () => {
    world.marked = 1;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    expect(to("/invoices", "DELETE")).toHaveLength(0);
    expect(mailsTo("ibrahim@example.com")).toHaveLength(0);
  });

  test("one client failing does not stop the next", async () => {
    world.clients = [{ ...CLIENT, id: "22222222-2222-4222-8222-222222222222", name: "Broken", hourly_rate_cents: null }, { ...CLIENT }];
    const { body } = await run();
    expect(body.results!.map((r) => r.status)).toEqual(["skipped", "sent"]);
  });
});

describe("what counts as this week", () => {
  test("hours dated after the day of the run wait for the next one", async () => {
    world.entries = [entry("a", "2026-11-24", 60), entry("z", "2999-01-01", 600)];
    const { body } = await run();
    expect(body.results![0]).toMatchObject({ status: "sent", minutes: 60, amountCents: 3500 });
    expect(decodeURIComponent(to("/time_entries", "PATCH")[0].url)).toContain("id=in.(a)");
  });
});

describe("the account of the work the client reads", () => {
  test("is asked for from the billed entries' notes only, with the instructions written here", async () => {
    await run();
    const call = to("api.anthropic.com")[0].body as { system: string; messages: { content: string }[] };
    expect(call.system).toContain("Use only what the notes support");
    expect(call.system).toContain("Never mention commits");
    // Only the words of the notes are sent: no days, no times.
    expect(JSON.parse(call.messages[0].content)).toEqual({ client: "Revora", notes: ["Booking calendar", "Rate import fix"] });
  });

  test("a commit message in the log never reaches the client, whatever the model does", async () => {
    world.entries = [entry("a", "2026-11-24", 183, "2 commits on Revora_Site: Added rewrite logic for the next.config.ts"), entry("b", "2026-11-25", 100, "Meeting about the launch")];
    // The model parrots the log back.
    world.modelText = JSON.stringify({ paragraphs: ["2 commits on Revora_Site: Added rewrite logic for the next.config.ts"] });
    await run();
    const text = String(mailsTo("ibrahim@example.com")[0].body!.text);
    expect(text).not.toContain("commit");
    expect(text).not.toContain("Revora_Site");
    expect(text).not.toContain("next.config");
    // What a person typed is shown in its place.
    expect(text).toContain("Meeting about the launch.");
  });

  test("the model failing, or answering with nonsense, never holds up the invoice", async () => {
    world.modelStatus = 529;
    expect((await run()).body.results![0].status).toBe("sent");
    // With no written account, the typed notes stand in for it.
    expect(String(mailsTo("ibrahim@example.com")[0].body!.text)).toContain("Booking calendar.");
    world.calls = [];
    world.invoice = null;
    world.modelStatus = 200;
    world.modelText = "I cannot help with that";
    expect((await run()).body.results![0].status).toBe("sent");
    expect(String(mailsTo("ibrahim@example.com")[0].body!.text)).not.toContain("cannot help");
  });

  test("an account that runs too long is left out", async () => {
    world.modelText = JSON.stringify({ paragraphs: ["x".repeat(900)] });
    await run();
    expect(String(mailsTo("ibrahim@example.com")[0].body!.text)).not.toContain("xxxx");
  });

  test("is not asked for when nothing is being sent", async () => {
    world.entries = [];
    await run();
    await run("?dry=1");
    expect(to("api.anthropic.com")).toHaveLength(0);
  });
});

describe("telling the studio", () => {
  test("a failure is emailed to unfold@codewithali.com with the reason", async () => {
    world.stripeFail = true;
    await run();
    const alerts = mailsTo("unfold@codewithali.com");
    expect(alerts).toHaveLength(1);
    expect(String(alerts[0].body!.subject)).toContain("Revora");
    expect(String(alerts[0].body!.text)).toContain("FAILED");
    expect(String(alerts[0].body!.text)).toContain("payment link could not be made");
  });

  test("a client skipped for a missing rate is reported too", async () => {
    world.clients = [{ ...CLIENT, hourly_rate_cents: null }];
    await run();
    expect(String(mailsTo("unfold@codewithali.com")[0].body!.text)).toContain("No hourly rate");
  });

  test("a clean run, a quiet week and a dry run send no alert", async () => {
    await run();
    world.entries = [];
    world.invoice = null;
    await run();
    world.stripeFail = true;
    await run("?dry=1");
    expect(mailsTo("unfold@codewithali.com")).toHaveLength(0);
  });
});

describe("how often a client is billed", () => {
  test("every two weeks: skipped the Friday after a run, billed the one after that", async () => {
    world.clients = [{ ...CLIENT, billing_cadence: "biweekly" }];
    world.lastRun = daysBefore(7);
    const first = await run();
    expect(first.body.results![0].status).toBe("not_due");
    expect(to("/invoices", "POST")).toHaveLength(0);
    expect(mailsTo("ibrahim@example.com")).toHaveLength(0);
    world.lastRun = daysBefore(14);
    expect((await run()).body.results![0].status).toBe("sent");
  });

  test("a client with no cadence set is weekly", async () => {
    world.lastRun = daysBefore(7);
    expect((await run()).body.results![0].status).toBe("sent");
  });
});

describe("POST /api/billing/run, from the app", () => {
  /**
   * Posts a body signed the way the desktop app signs it.
   * @param body The body to send.
   * @param secret The signing secret; pass a wrong one to forge a request.
   */
  const ask = async (body: unknown, secret = process.env.EMAIL_HMAC_SECRET!) => {
    const raw = JSON.stringify(body);
    const timestamp = new Date().toISOString();
    const sig = createHmac("sha256", secret).update(`${timestamp}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
    const r = await appRoute.POST(new Request("http://site/api/billing/run", { method: "POST", headers: { authorization: `Bearer ${sig}`, timestamp, "content-type": "application/json" }, body: raw }));
    const text = await r.text();
    try {
      return { status: r.status, body: JSON.parse(text) as { result?: Json; error?: string } };
    } catch {
      return { status: r.status, body: { error: text } as { result?: Json; error?: string } };
    }
  };
  const id = CLIENT.id as string;

  test("a forged signature is refused before anything is read", async () => {
    expect((await ask({ clientId: id, mode: "preview" }, "y".repeat(40))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });

  test("it cannot run the real billing: only preview and test are accepted", async () => {
    expect((await ask({ clientId: id, mode: "real" })).status).toBe(400);
    expect((await ask({ clientId: id })).status).toBe(400);
    expect((await ask({ clientId: "not-an-id", mode: "preview" })).status).toBe(400);
    expect(writes()).toHaveLength(0);
  });

  test("a preview works out the total and changes nothing", async () => {
    const r = await ask({ clientId: id, mode: "preview" });
    expect(r.status).toBe(200);
    expect(r.body.result).toMatchObject({ status: "would_send", minutes: 283, amountCents: 16520 });
    expect(writes()).toHaveLength(0);
  });

  test("a test emails a founder the invoice and bills nothing", async () => {
    const r = await ask({ clientId: id, mode: "test", to: "ALI@example.com" });
    expect(r.status).toBe(200);
    expect(r.body.result).toMatchObject({ status: "test_sent", amountCents: 16520 });
    const mails = to("api.resend.com");
    expect(mails).toHaveLength(1);
    expect(mails[0].body!.to).toEqual(["ali@example.com"]);
    expect(String(mails[0].body!.subject)).toStartWith("[Test]");
    expect((mails[0].body!.attachments as { filename: string }[])[0].filename).toBe("Invoice-TEST.pdf");
    // Nothing raised, marked, linked or recorded, and the client heard nothing.
    expect(world.calls.filter((c) => c.url.startsWith("https://db.example") && c.method !== "GET")).toHaveLength(0);
    expect(to("api.stripe.com")).toHaveLength(0);
    expect(mailsTo("ibrahim@example.com")).toHaveLength(0);
  });

  test("a test can only go to a founder's own address", async () => {
    const r = await ask({ clientId: id, mode: "test", to: "ibrahim@example.com" });
    expect(r.status).toBe(403);
    expect(to("api.resend.com")).toHaveLength(0);
    expect((await ask({ clientId: id, mode: "test" })).status).toBe(400);
  });

  test("a test works for a client with no contact email yet", async () => {
    world.clients = [{ ...CLIENT, contact_email: null }];
    expect((await ask({ clientId: id, mode: "test", to: "ali@example.com" })).body.result).toMatchObject({ status: "test_sent" });
  });
});

describe("after a full run", () => {
  test("the founders get the week's summary, and a notification is recorded for the invoice", async () => {
    await run();
    const summaries = mailsTo("ali@example.com").filter((m) => String(m.body!.subject).startsWith("This week:"));
    expect(summaries).toHaveLength(1);
    expect(String(summaries[0].body!.text)).toContain("Revora #77 ($165.20)");
    expect(to("/notifications", "POST").map((c) => c.body!.kind)).toEqual(["invoice_sent", "weekly_summary"]);
  });

  test("a dry run and a single-client run send no summary", async () => {
    await run("?dry=1");
    await run(`?client=${CLIENT.id}`);
    expect(mailsTo("ali@example.com").filter((m) => String(m.body!.subject).startsWith("This week:"))).toHaveLength(0);
  });
});

describe("POST /api/billing/now", () => {
  /**
   * Calls the route the way the desktop app does: signed, with the signed-in person's token.
   * @param body The JSON body.
   * @param token The sign-in token, or null to send none.
   * @param secret The signing secret; pass a wrong one to check the door.
   */
  const now = async (body: unknown, token: string | null = "user-token", secret = process.env.EMAIL_HMAC_SECRET!) => {
    const raw = JSON.stringify(body);
    const timestamp = new Date().toISOString();
    const sig = createHmac("sha256", secret).update(`${timestamp}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
    const r = await nowRoute.POST(new Request("http://site/api/billing/now", { method: "POST", headers: { authorization: `Bearer ${sig}`, timestamp, "content-type": "application/json", ...(token ? { "x-user-token": token } : {}) }, body: raw }));
    // A refused signature answers in plain text, not JSON.
    return { status: r.status, body: (await r.json().catch(() => ({}))) as { result?: Json; error?: string } };
  };

  test("a wrong signature is refused before anything is read", async () => {
    expect((await now({ clientId: CLIENT.id, mode: "bill" }, "user-token", "y".repeat(40))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });

  test("no sign-in, or one that is not valid, bills nobody", async () => {
    expect((await now({ clientId: CLIENT.id, mode: "bill" }, null)).status).toBe(401);
    world.rank = null;
    expect((await now({ clientId: CLIENT.id, mode: "bill" })).status).toBe(401);
    expect(writes()).toHaveLength(0);
  });

  test("someone who is not a founder is refused, and bills nobody", async () => {
    world.rank = 50;
    const { status } = await now({ clientId: CLIENT.id, mode: "bill" });
    expect(status).toBe(403);
    expect(writes()).toHaveLength(0);
  });

  test("a founder bills the client now, on a day already handled and with automatic billing off", async () => {
    world.lastRun = TODAY;
    world.clients = [{ ...CLIENT, auto_billing: false, billing_cadence: "monthly" }];
    const { status, body } = await now({ clientId: CLIENT.id, mode: "bill" });
    expect(status).toBe(200);
    expect(body.result).toMatchObject({ status: "sent", invoiceId: 77, amountCents: 16520 });
    expect(to("/invoices", "POST")).toHaveLength(1);
    expect(mailsTo("ibrahim@example.com")).toHaveLength(1);
  });

  test("a retry sends the invoice the failed run raised, and raises nothing new", async () => {
    world.failedRun = { invoice_id: 77, period_end: daysBefore(1) };
    world.invoice = { invoice_id: 77, invoice_title: "Revora, Nov 24 to Nov 25", status: "pending", subtotal: 165.2, outcome: 165.2, item_1: "Hours, Nov 24 to Nov 25", qty_1: 4.72, payment_ref: null, payment_link_id: null, payment_link_url: null, payment_link_amount_cents: null };
    const { status, body } = await now({ clientId: CLIENT.id, mode: "retry" });
    expect(status).toBe(200);
    expect(body.result).toMatchObject({ status: "sent", invoiceId: 77, amountCents: 16520, minutes: 283 });
    expect(to("/invoices", "POST")).toHaveLength(0);
    expect(to("/time_entries", "PATCH")).toHaveLength(0);
    const [mail] = mailsTo("ibrahim@example.com");
    expect(mail.body!.subject).toContain("Invoice #77");
    expect(to("/billing_runs", "POST")[0].body).toMatchObject({ status: "sent", invoice_id: 77 });
  });

  test("a retry does nothing when there is no failed run, the invoice went out since, or it is paid", async () => {
    expect((await now({ clientId: CLIENT.id, mode: "retry" })).body.result).toMatchObject({ status: "skipped" });
    world.failedRun = { invoice_id: 77, period_end: daysBefore(1) };
    world.sentSince = true;
    expect((await now({ clientId: CLIENT.id, mode: "retry" })).body.result).toMatchObject({ status: "already" });
    world.sentSince = false;
    world.invoice = { invoice_id: 77, status: "paid", outcome: 165.2 };
    expect((await now({ clientId: CLIENT.id, mode: "retry" })).body.result).toMatchObject({ status: "skipped" });
    expect(world.calls.filter((c) => c.url.includes("api.resend.com"))).toHaveLength(0);
  });

  test("a retry that fails again says so and is recorded as failed", async () => {
    world.failedRun = { invoice_id: 77, period_end: daysBefore(1) };
    world.invoice = { invoice_id: 77, invoice_title: "Revora", status: "pending", subtotal: 165.2, outcome: 165.2, payment_ref: null, payment_link_id: null, payment_link_url: null, payment_link_amount_cents: null };
    world.mailFail = true;
    const { body } = await now({ clientId: CLIENT.id, mode: "retry" });
    expect(body.result).toMatchObject({ status: "failed", invoiceId: 77 });
    expect(to("/billing_runs", "POST")[0].body).toMatchObject({ status: "failed" });
  });
});

describe("the job records that it ran", () => {
  test("a full run writes one row to job_runs, and a dry run or a single client does not", async () => {
    await run();
    expect(to("/job_runs", "POST")).toHaveLength(1);
    expect(to("/job_runs", "POST")[0].body).toMatchObject({ job: "weekly-billing", ok: true, summary: "1 invoice sent" });
    world.calls = [];
    await run("?dry=1");
    await run(`?client=${CLIENT.id}`);
    expect(to("/job_runs", "POST")).toHaveLength(0);
  });
});
