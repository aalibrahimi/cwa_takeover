/**
 * reminders-summary.test.ts. The daily reminders for unpaid invoices, and the Friday summary's sums.
 *
 *   bun test
 *
 * The database, Stripe and the mail service are replaced by one fake `fetch`. What is checked is who gets
 * chased and when: only invoices linked to a client that is switched on, twice at most, never one that is
 * paid, and never two emails for one reminder.
 *
 * A change that flips one of these assertions changes what clients are sent. Treat a failure as a decision
 * to make, not a test to update.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

process.env.CRON_SECRET = "c".repeat(32);
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.RESEND_API_KEY = "re_fake";

type Json = Record<string, unknown>;
type Call = { method: string; url: string; body: Json | null };
const DAY = 86_400_000;
const CLIENT_ID = "11111111-1111-4111-8111-111111111111";
const invoice = (id: number, ageDays: number, reminders = 0, extra: Json = {}): Json => ({ invoice_id: id, invoice_title: "Revora, Nov 24", client_name: "Ibrahim", client_email: "ibrahim@example.com", client_account_id: CLIENT_ID, subtotal: 350, outcome: 350, creation_date: Date.now() - ageDays * DAY - 60_000, reminder_count: reminders, payment_link_url: "https://buy.stripe.com/test_1", status: "pending", ...extra });

const world = {
  calls: [] as Call[],
  clients: [] as Json[],
  invoices: [] as Json[],
  /** False to make the "count it first" update match no row, as when another run got there first. */
  claim: true,
  mailFail: false,
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init.method ?? "GET";
  let body: Json | null = null;
  try {
    body = init.body ? (JSON.parse(String(init.body)) as Json) : null;
  } catch {
    /* form-encoded */
  }
  world.calls.push({ method, url, body });
  if (url.startsWith("https://db.example/rest/v1/")) {
    const table = url.slice("https://db.example/rest/v1/".length).split("?")[0];
    if (method === "GET" && table === "client_accounts") return json(world.clients);
    if (method === "GET" && table === "invoices") return json(world.invoices);
    if (method === "GET" && table === "employee") return json([{ email: "ali@example.com" }]);
    if (method === "PATCH" && table === "invoices") return json(world.claim ? [{ invoice_id: 1 }] : []);
    return json([{}], 201);
  }
  if (url.includes("api.resend.com")) return world.mailFail ? json({ name: "validation_error", message: "nope" }, 422) : json({ id: "em_1" });
  return json({ error: { message: `unexpected ${url}` } }, 500);
};

let route: { GET: (r: Request) => Promise<Response> };
let lib: typeof import("../src/lib/billing/reminders");
let summary: typeof import("../src/lib/billing/summary");

beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/cron/invoice-reminders/route");
  lib = await import("../src/lib/billing/reminders");
  summary = await import("../src/lib/billing/summary");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], clients: [{ id: CLIENT_ID, name: "Revora" }], invoices: [invoice(21, 8)], claim: true, mailFail: false });
});

const run = async (query = "", secret = process.env.CRON_SECRET!) => {
  const r = await route.GET(new Request(`http://site/api/cron/invoice-reminders${query}`, { headers: { authorization: `Bearer ${secret}` } }));
  return { status: r.status, body: (await r.json()) as { results?: Json[] } };
};
const mailsTo = (address: string) => world.calls.filter((c) => c.url.includes("api.resend.com") && (c.body?.to as string[] | undefined)?.includes(address));
/** Everything written, apart from the one row in job_runs that says the job ran: that row changes nothing for any client. */
const writes = () => world.calls.filter((c) => c.method !== "GET" && !c.url.includes("/job_runs"));

describe("when an invoice is reminded", () => {
  test("the rule: once at 7 days, once more at 14, never after 60, never a third time", () => {
    expect(lib.reminderDue(6, 0)).toBe(0);
    expect(lib.reminderDue(7, 0)).toBe(1);
    expect(lib.reminderDue(13, 1)).toBe(0);
    expect(lib.reminderDue(14, 1)).toBe(2);
    expect(lib.reminderDue(30, 2)).toBe(0);
    expect(lib.reminderDue(61, 0)).toBe(0);
  });

  test("a wrong secret is refused and nothing is read", async () => {
    expect((await run("", "nope".repeat(8))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });

  test("only clients that are switched on are asked for, and only their linked, pending invoices", async () => {
    await run();
    expect(world.calls[0].url).toContain("client_accounts?auto_reminders=is.true");
    const q = decodeURIComponent(world.calls[1].url);
    expect(q).toContain("status=eq.pending");
    expect(q).toContain(`client_account_id=in.(${CLIENT_ID})`);
  });

  test("with no client switched on, nothing else is read and nobody is emailed", async () => {
    world.clients = [];
    await run();
    // One read of the clients, and the row that says the job ran.
    expect(world.calls.filter((c) => !c.url.includes("/job_runs"))).toHaveLength(1);
    expect(world.calls.filter((c) => c.url.includes("/job_runs"))[0].body).toMatchObject({ job: "invoice-reminders", ok: true, summary: "Nothing to remind" });
  });

  test("a first reminder goes to the client with the amount and the pay link, and is counted", async () => {
    const { body } = await run();
    expect(body.results![0]).toMatchObject({ invoiceId: 21, client: "Revora", status: "reminded" });
    const [mail] = mailsTo("ibrahim@example.com");
    expect(String(mail.body!.subject)).toBe("Reminder: invoice #21 from CodeWithAli");
    expect(String(mail.body!.text)).toContain("$350.00");
    expect(String(mail.body!.text)).toContain("https://buy.stripe.com/test_1");
    const claim = world.calls.find((c) => c.method === "PATCH")!;
    expect(claim.url).toContain("reminder_count=eq.0");
    expect(claim.body).toMatchObject({ reminder_count: 1 });
    // The founders are not bothered by a first reminder.
    expect(mailsTo("ali@example.com")).toHaveLength(0);
  });

  test("the second reminder says so, and the founders are told it was the last", async () => {
    world.invoices = [invoice(21, 15, 1)];
    const { body } = await run();
    expect(body.results![0].status).toBe("last_reminder");
    expect(String(mailsTo("ibrahim@example.com")[0].body!.subject)).toStartWith("Second reminder");
    expect(String(mailsTo("ali@example.com")[0].body!.text)).toContain("No more will be sent");
  });

  test("an invoice too new, already reminded twice, or over 60 days old is left alone", async () => {
    world.invoices = [invoice(1, 3), invoice(2, 40, 2), invoice(3, 90)];
    const { body } = await run();
    expect(body.results).toHaveLength(0);
    expect(writes()).toHaveLength(0);
  });

  test("if another run counted it first, no email is sent", async () => {
    world.claim = false;
    await run();
    expect(world.calls.filter((c) => c.url.includes("api.resend.com"))).toHaveLength(0);
  });

  test("a refused email takes the count back, so tomorrow tries again", async () => {
    world.mailFail = true;
    const { body } = await run();
    expect(body.results![0].status).toBe("failed");
    const patches = world.calls.filter((c) => c.method === "PATCH");
    expect(patches[patches.length - 1].body).toMatchObject({ reminder_count: 0 });
  });

  test("a dry run lists what would go and changes nothing", async () => {
    const { body } = await run("?dry=1");
    expect(body.results![0].status).toBe("would_remind");
    expect(writes()).toHaveLength(0);
  });
});

describe("the Friday summary's sums", () => {
  test("adds up what was billed, paid and owed, and the hours per person", () => {
    const f = summary.summaryFigures(
      [
        { clientId: "a", client: "Revora", status: "sent", invoiceId: 31, amountCents: 16520 },
        { clientId: "b", client: "Acme", status: "sent", invoiceId: 32, amountCents: 35000 },
        { clientId: "c", client: "Broken", status: "skipped", detail: "No hourly rate to price the hours." },
        { clientId: "d", client: "Quiet", status: "nothing" },
      ],
      [{ subtotal: 350, outcome: null }, { subtotal: 500, outcome: 425 }],
      [{ subtotal: 165.2, outcome: 165.2 }],
      [{ user_id: "u1", duration_minutes: 120 }, { user_id: "u2", duration_minutes: 300 }, { user_id: "u1", duration_minutes: 30 }],
      { u1: "Ali", u2: "Hanif" },
    );
    expect(f).toMatchObject({ billedCents: 51520, paidCents: 77500, paidCount: 2, owedCents: 16520, owedCount: 1, totalMinutes: 450 });
    expect(f.byPerson).toEqual([{ name: "Hanif", minutes: 300 }, { name: "Ali", minutes: 150 }]);
    expect(f.attention).toEqual(["Broken: No hourly rate to price the hours."]);
  });
});
