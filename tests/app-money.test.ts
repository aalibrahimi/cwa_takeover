/**
 * app-money.test.ts. The wallet and Stripe summary for the phone app.
 *
 *   bun test
 *
 * Stripe and the database are replaced by one fake `fetch`. What is checked: only a signed-in founder gets an
 * answer, Stripe is not asked for anyone else, and the sums are right (refunds taken off, failed payments and
 * other currencies left out).
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
process.env.STRIPE_SECRET_KEY = "sk_test_x";

const world = { stripeCalls: [] as string[], rank: 100 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const charge = (over: Record<string, unknown>) => ({ id: "ch", amount: 0, amount_refunded: 0, currency: "usd", created: 1_796_000_000, paid: true, status: "succeeded", description: null, billing_details: { name: "Dana Reyes" }, ...over });
const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("/auth/v1/user")) return new Headers(init.headers).get("authorization") === "Bearer good" ? json({ id: "11111111-1111-1111-1111-111111111111" }) : json({}, 401);
  if (url.includes("/rest/v1/employee")) return json([{ username: "Ali", role: "Engineer", role_rank: world.rank }]);
  if (url.startsWith("https://api.stripe.com")) {
    world.stripeCalls.push(url);
    if (url.includes("/balance")) return json({ available: [{ amount: 162500, currency: "usd" }, { amount: 999, currency: "eur" }], pending: [{ amount: 471250, currency: "usd" }] });
    if (url.includes("/payouts")) return json({ data: [{ id: "po_1", amount: 94000, currency: "usd", status: "paid", arrival_date: 1_795_000_000 }], has_more: false });
    if (url.includes("created%5Blt%5D")) return json({ data: [charge({ id: "ch_old", amount: 98000 })], has_more: false });
    return json({ data: [charge({ id: "ch_1", amount: 162500, amount_refunded: 2500 }), charge({ id: "ch_failed", amount: 5000, paid: false, status: "failed" }), charge({ id: "ch_eur", amount: 7000, currency: "eur" })], has_more: false });
  }
  return json({}, 500);
};

let route: { GET: (r: Request) => Promise<Response> };
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/app/money/route");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { stripeCalls: [], rank: 100 });
  process.env.STRIPE_SECRET_KEY = "sk_test_x";
});
const ask = async (token?: string) => {
  const r = await route.GET(new Request("http://site/api/app/money", { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

describe("GET /api/app/money", () => {
  test("no sign-in gets nothing, and Stripe is not asked", async () => {
    expect((await ask()).status).toBe(401);
    expect((await ask("bad")).status).toBe(401);
    expect(world.stripeCalls).toHaveLength(0);
  });

  test("someone who is not a founder is refused, and Stripe is not asked", async () => {
    world.rank = 50;
    expect((await ask("good")).status).toBe(403);
    expect(world.stripeCalls).toHaveLength(0);
  });

  test("a founder gets the balance and the month's total, in dollars only", async () => {
    const r = await ask("good");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ connected: true, availableCents: 162500, pendingCents: 471250, monthCents: 160000, lastMonthCents: 98000, partial: false });
    // The failed payment and the one in another currency are not counted or listed.
    expect(r.body.monthCount).toBe(1);
    expect((r.body.payments as { id: string }[]).map((p) => p.id)).toEqual(["ch_1", "ch_old"]);
    expect((r.body.payouts as { amountCents: number }[])[0].amountCents).toBe(94000);
  });

  test("with no Stripe key it says so instead of failing", async () => {
    delete process.env.STRIPE_SECRET_KEY;
    const r = await ask("good");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ connected: false });
  });
});
