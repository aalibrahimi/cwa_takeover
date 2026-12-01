/**
 * push-events.test.ts. What the database reports, and who is told.
 *
 *   bun test
 *
 * The database is replaced by one fake `fetch`. Pushing itself is off here (no push keys are set), so what is
 * checked is the decision: what gets recorded in the notifications list, and what is left alone. The route's
 * shared secret is checked too.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.PUSH_WEBHOOK_SECRET = "a-long-shared-secret-value";
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;

const world = { recorded: [] as Record<string, unknown>[], founders: ["Ali", "Hanif"], alreadyPaid: false };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
  if (url.includes("/rest/v1/employee")) {
    const name = /username=eq\.([^&]+)/.exec(url)?.[1] ?? "";
    return json(world.founders.includes(name) ? [{ role: "COO", role_rank: 99 }] : [{ role: "Intern", role_rank: 10 }]);
  }
  if (url.includes("/rest/v1/notifications") && (init.method ?? "GET") === "GET") return json(world.alreadyPaid ? [{ id: "n" }] : []);
  if (url.includes("/rest/v1/notifications")) {
    world.recorded.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return json([{}], 201);
  }
  return json([]);
};

let events: typeof import("../src/lib/pushEvents");
let route: { POST: (r: Request) => Promise<Response> };
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  events = await import("../src/lib/pushEvents");
  route = await import("../src/app/api/push/event/route");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { recorded: [], founders: ["Ali", "Hanif"], alreadyPaid: false });
});
const task = (over: Record<string, unknown> = {}) => ({ todo_id: 5, title: "Ship the phone app", assignee: ["Ali"], assigned_by: "Hanif", deadline: "2026-12-02", ...over });

describe("a task", () => {
  test("given by a founder to someone else is recorded, naming both", async () => {
    await events.handleTableEvent({ type: "INSERT", table: "cwa_todos", record: task() });
    expect(world.recorded).toHaveLength(1);
    expect(world.recorded[0].kind).toBe("task_assigned");
    expect(world.recorded[0].title).toBe("Hanif gave Ali a task");
    expect(world.recorded[0].body).toBe("Ship the phone app. Due 2026-12-02.");
  });

  test("someone adds for themselves says nothing", async () => {
    await events.handleTableEvent({ type: "INSERT", table: "cwa_todos", record: task({ assigned_by: "Ali" }) });
    expect(world.recorded).toHaveLength(0);
  });

  test("given by someone who is not a founder says nothing", async () => {
    await events.handleTableEvent({ type: "INSERT", table: "cwa_todos", record: task({ assigned_by: "Sem" }) });
    expect(world.recorded).toHaveLength(0);
  });

  test("that gains a person later tells only the person added", async () => {
    await events.handleTableEvent({ type: "UPDATE", table: "cwa_todos", record: task({ assignee: ["Ali", "Cesar"], assigned_by: "Hanif" }), old_record: task() });
    expect(world.recorded[0].title).toBe("Hanif gave Cesar a task");
  });

  test("edited without a new person says nothing", async () => {
    await events.handleTableEvent({ type: "UPDATE", table: "cwa_todos", record: task({ title: "Renamed" }), old_record: task() });
    expect(world.recorded).toHaveLength(0);
  });
});

describe("a client and an invoice", () => {
  test("a new client is recorded with its contact", async () => {
    await events.handleTableEvent({ type: "INSERT", table: "client_accounts", record: { id: "c1", name: "Northwind", contact_name: "Dana Reyes" } });
    expect(world.recorded[0]).toMatchObject({ kind: "client_added", title: "New client: Northwind", body: "Contact: Dana Reyes.", client_id: "c1" });
  });

  test("an invoice made by hand is recorded", async () => {
    await events.handleTableEvent({ type: "INSERT", table: "invoices", record: { invoice_id: 12, client_name: "Northwind", outcome: 1800, note: "" } });
    expect(world.recorded[0]).toMatchObject({ kind: "invoice_created", title: "Invoice #12 made for Northwind: $1,800", invoice_id: 12 });
  });

  test("an automatic invoice is left to the Friday run to announce", async () => {
    await events.handleTableEvent({ type: "INSERT", table: "invoices", record: { invoice_id: 13, client_name: "Revora", outcome: 4712.5, note: "Billed automatically for work through Nov 28." } });
    expect(world.recorded).toHaveLength(0);
  });

  test("an invoice marked paid is recorded once", async () => {
    const paid = { type: "UPDATE", table: "invoices", record: { invoice_id: 12, client_name: "Northwind", outcome: 1800, status: "paid", paid_via: "bank transfer" }, old_record: { status: "pending" } };
    await events.handleTableEvent(paid);
    expect(world.recorded[0]).toMatchObject({ kind: "invoice_paid", title: "Northwind paid invoice #12: $1,800", body: "Marked paid, by bank transfer." });
    // Stripe already said so: nothing more is recorded.
    world.alreadyPaid = true;
    await events.handleTableEvent(paid);
    expect(world.recorded).toHaveLength(1);
  });

  test("an invoice edited while already paid says nothing", async () => {
    await events.handleTableEvent({ type: "UPDATE", table: "invoices", record: { invoice_id: 12, status: "paid" }, old_record: { status: "paid" } });
    expect(world.recorded).toHaveLength(0);
  });
});

describe("POST /api/push/event", () => {
  const post = (secret: string | null, body: unknown) => route.POST(new Request("http://site/api/push/event", { method: "POST", headers: secret ? { "x-push-secret": secret } : {}, body: JSON.stringify(body) }));

  test("refuses a request without the shared secret, and records nothing", async () => {
    expect((await post(null, { type: "INSERT", table: "client_accounts", record: { id: "c1", name: "X" } })).status).toBe(401);
    expect((await post("the-wrong-secret-value-here", { type: "INSERT", table: "client_accounts", record: { id: "c1", name: "X" } })).status).toBe(401);
    expect(world.recorded).toHaveLength(0);
  });

  test("with the secret, handles the event", async () => {
    const r = await post("a-long-shared-secret-value", { type: "INSERT", table: "client_accounts", record: { id: "c1", name: "Northwind" } });
    expect(r.status).toBe(200);
    expect(world.recorded).toHaveLength(1);
  });

  test("ignores a table it has no rule for", async () => {
    const r = await post("a-long-shared-secret-value", { type: "INSERT", table: "employee", record: { username: "x" } });
    expect(((await r.json()) as { sent: number }).sent).toBe(0);
    expect(world.recorded).toHaveLength(0);
  });
});
