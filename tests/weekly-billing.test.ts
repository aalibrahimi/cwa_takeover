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
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

process.env.CRON_SECRET = "c".repeat(32);
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.RESEND_API_KEY = "re_fake";

type Json = Record<string, unknown>;
type Call = { method: string; url: string; body: Json | null; raw: string };

const CLIENT: Json = { id: "11111111-1111-4111-8111-111111111111", name: "Revora", status: "active", contact_name: "Ibrahim", contact_email: "ibrahim@example.com", hourly_rate_cents: 3500, company: "CodeWithAli", auto_billing: true };
const entry = (id: string, date: string, minutes: number, description = "Work") => ({ id, date, duration_minutes: minutes, description, is_billable: true, invoice_id: null });

/** What the stand-ins hold and answer with. Reset before every test. */
const world = {
  calls: [] as Call[],
  clients: [] as Json[],
  entries: [] as Json[],
  alreadyRan: false,
  /** How many entries a "mark as billed" call reports. null means all that were asked for. */
  marked: null as number | null,
  mailFail: false,
  stripeFail: false,
  invoice: null as Json | null,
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
    if (method === "GET" && table === "billing_runs") return json(world.alreadyRan ? [{ id: "r1" }] : []);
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
  if (url.includes("api.stripe.com") && world.stripeFail) return json({ error: { message: "card network down" } }, 500);
  if (url.endsWith("/prices")) return json({ id: "price_1" });
  if (url.endsWith("/payment_links")) return json({ id: "plink_1", url: "https://buy.stripe.com/test_1" });
  if (url.includes("api.resend.com")) return world.mailFail ? json({ name: "validation_error", message: "nope" }, 422) : json({ id: "em_1" });
  return json({ error: { message: `unexpected ${url}` } }, 500);
};

let route: { GET: (r: Request) => Promise<Response> };

beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/cron/weekly-billing/route");
});

beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], clients: [{ ...CLIENT }], entries: [entry("a", "2026-11-24", 183, "Booking calendar"), entry("b", "2026-11-25", 100, "Rate import fix")], alreadyRan: false, marked: null, mailFail: false, stripeFail: false, invoice: null });
});

/**
 * Calls the job the way Vercel Cron does.
 * @param query Anything after the path ("?dry=1").
 * @param secret The bearer secret; pass a wrong one to check the door.
 */
const run = async (query = "", secret = process.env.CRON_SECRET!) => {
  const r = await route.GET(new Request(`http://site/api/cron/weekly-billing${query}`, { headers: { authorization: `Bearer ${secret}` } }));
  return { status: r.status, body: (await r.json()) as { results?: Json[]; error?: string } };
};
const writes = () => world.calls.filter((c) => c.method !== "GET");
const to = (part: string, method?: string) => world.calls.filter((c) => c.url.includes(part) && (!method || c.method === method));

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
    const mails = to("api.resend.com");
    expect(mails).toHaveLength(1);
    const mail = mails[0].body!;
    expect(mail.to).toEqual(["ibrahim@example.com"]);
    expect(mail.from).toBe("CodeWithAli <mailer@codewithali.com>");
    expect(String(mail.text)).toContain("Booking calendar (3 h 3 min)");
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
    expect(to("api.resend.com")).toHaveLength(0);
    expect(to("/billing_runs", "POST")[0].body).toMatchObject({ status: "nothing" });
  });

  test("already billed for this period: nothing is written at all", async () => {
    world.alreadyRan = true;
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
    expect(to("api.resend.com")).toHaveLength(1);
    expect(to("/billing_runs", "POST")[0].body).toMatchObject({ status: "failed", invoice_id: 77 });
    expect(to("/client_activity", "POST")).toHaveLength(0);
  });

  test("Stripe is down: no email goes out without a way to pay", async () => {
    world.stripeFail = true;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    expect(to("api.resend.com")).toHaveLength(0);
  });

  test("the hours were billed by something else first: the empty invoice is removed and nothing is sent", async () => {
    world.marked = 0;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    expect(to("/invoices", "DELETE")).toHaveLength(1);
    expect(to("api.stripe.com")).toHaveLength(0);
    expect(to("api.resend.com")).toHaveLength(0);
  });

  test("only some hours could be marked: nothing is sent, and the invoice is left for a person to check", async () => {
    world.marked = 1;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    expect(to("/invoices", "DELETE")).toHaveLength(0);
    expect(to("api.resend.com")).toHaveLength(0);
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
