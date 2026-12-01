/**
 * pin-login.test.ts. Signing into the phone app with an email and a PIN.
 *
 *   bun test
 *
 * The database and the sign-in service are replaced by one fake `fetch`. What is checked: a wrong PIN and an
 * unknown email get the same answer, a locked email is refused, nothing asks for a sign-in token unless the
 * database said the PIN was right, and a malformed request never reaches the database.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";

const world = { calls: [] as { url: string; body: Record<string, unknown> }[], verdict: "ok", account: true };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  world.calls.push({ url, body: JSON.parse(String(init.body ?? "{}")) as Record<string, unknown> });
  if (url.endsWith("/rest/v1/rpc/check_app_pin")) return json(world.verdict);
  if (url.endsWith("/auth/v1/admin/generate_link")) return world.account ? json({ hashed_token: "tok_123" }) : json({ msg: "User not found" }, 404);
  return json({}, 500);
};

let route: { POST: (r: Request) => Promise<Response> };
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/app/pin-login/route");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], verdict: "ok", account: true });
});
const ask = async (body: unknown) => {
  const r = await route.POST(new Request("http://site/api/app/pin-login", { method: "POST", body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as { tokenHash?: string; error?: string } };
};
const tokenRequests = () => world.calls.filter((c) => c.url.includes("generate_link"));

describe("POST /api/app/pin-login", () => {
  test("the right PIN gets a one-time sign-in token for that email", async () => {
    const r = await ask({ email: " Ali@Example.com ", pin: "4321" });
    expect(r.status).toBe(200);
    expect(r.body.tokenHash).toBe("tok_123");
    expect(world.calls[0].body).toEqual({ p_email: "ali@example.com", p_pin: "4321" });
    expect(tokenRequests()[0].body).toEqual({ type: "magiclink", email: "ali@example.com" });
  });

  test("a wrong PIN is refused and no token is asked for", async () => {
    world.verdict = "wrong";
    const r = await ask({ email: "ali@example.com", pin: "0000" });
    expect(r.status).toBe(401);
    expect(tokenRequests()).toHaveLength(0);
  });

  test("a locked email is refused, even with the right PIN", async () => {
    world.verdict = "locked";
    expect((await ask({ email: "ali@example.com", pin: "4321" })).status).toBe(423);
    expect(tokenRequests()).toHaveLength(0);
  });

  test("a malformed email or PIN never reaches the database", async () => {
    expect((await ask({ email: "not-an-email", pin: "4321" })).status).toBe(400);
    expect((await ask({ email: "ali@example.com", pin: "12" })).status).toBe(400);
    expect((await ask({ email: "ali@example.com", pin: "12ab" })).status).toBe(400);
    expect((await ask({ email: "ali@example.com" })).status).toBe(400);
    expect(world.calls).toHaveLength(0);
  });

  test("a PIN for an email with no account signs nobody in", async () => {
    world.account = false;
    const r = await ask({ email: "ghost@example.com", pin: "4321" });
    expect(r.status).toBe(401);
    expect(r.body.tokenHash).toBeUndefined();
  });
});
