/**
 * vault.test.ts. Setting environment variables on Vercel projects from the desktop app.
 *
 *   bun test
 *
 * Vercel and the database are replaced by one fake `fetch`. What is checked: who may use the vault, that a
 * value goes to Vercel and nowhere else, that names are read without values, and that every set is recorded.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";

process.env.EMAIL_HMAC_SECRET = "x".repeat(40);
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.VERCEL_TOKEN = "vercel-token";
process.env.VERCEL_TEAM = "codewithali";

type Json = Record<string, unknown>;
const SECRET = "AIzaSy-this-is-the-secret-value-0001";
const world = { calls: [] as { method: string; url: string; body: string; auth: string }[], rank: 99 as number | null, vercelStatus: 201, vercelBody: {} as Json };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init.method ?? "GET";
  world.calls.push({ method, url, body: String(init.body ?? ""), auth: String((init.headers as Record<string, string> | undefined)?.Authorization ?? "") });
  if (url.startsWith("https://db.example/auth/v1/user")) return world.rank === null ? json({}, 401) : json({ id: "22222222-2222-4222-8222-222222222222" });
  if (url.startsWith("https://db.example/rest/v1/employee")) return json([{ username: "ali", role: "x", role_rank: world.rank }]);
  if (url.startsWith("https://db.example/rest/v1/")) return json([{}], 201);
  if (url.startsWith("https://api.vercel.com/v9/projects?")) return json({ projects: [{ name: "cwa-takeover" }, { name: "takeover-b2b" }] });
  if (url.startsWith("https://api.vercel.com/v9/projects/cwa-takeover/env")) return json({ envs: [{ key: "STRIPE_SECRET_KEY", target: ["production"], type: "sensitive", updatedAt: 1796000000000, value: "must-not-be-passed-on" }, { key: "ANTHROPIC_API_KEY", target: "production" }] });
  if (url.startsWith("https://api.vercel.com/v10/projects/")) return json(world.vercelBody, world.vercelStatus);
  return new Response("not found", { status: 404 });
};

let route: { POST: (r: Request) => Promise<Response> };
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/vault/[action]/route");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(world, { calls: [], rank: 99, vercelStatus: 201, vercelBody: { created: { key: "X" }, failed: [] } });
});

/**
 * Calls the vault the way the desktop app does.
 * @param action "projects", "list" or "set".
 * @param body The JSON body.
 * @param token The sign-in token, or null to send none.
 * @param secret The signing secret; pass a wrong one to check the door.
 */
const ask = async (action: string, body: unknown, token: string | null = "t", secret = process.env.EMAIL_HMAC_SECRET!) => {
  const raw = JSON.stringify(body);
  const timestamp = new Date().toISOString();
  const sig = createHmac("sha256", secret).update(`${timestamp}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
  const r = await route.POST(new Request(`http://site/api/vault/${action}`, { method: "POST", headers: { authorization: `Bearer ${sig}`, timestamp, "content-type": "application/json", ...(token ? { "x-user-token": token } : {}) }, body: raw }));
  return { status: r.status, text: await r.clone().text(), body: (await r.json().catch(() => ({}))) as Json };
};
const toVercel = () => world.calls.filter((c) => c.url.startsWith("https://api.vercel.com"));
const toDb = () => world.calls.filter((c) => c.url.includes("/rest/v1/vault_pushes"));
const SET = { project: "cwa-takeover", key: "GOOGLE_PLACES_KEY", value: SECRET, targets: ["production"] };

describe("who may use the vault", () => {
  test("a request that is not signed by the app, or has no founder signed in, reaches nothing", async () => {
    expect((await ask("set", SET, "t", "w".repeat(40))).status).toBe(401);
    expect((await ask("set", SET, null)).status).toBe(401);
    world.rank = null;
    expect((await ask("set", SET)).status).toBe(401);
    world.rank = 50;
    expect((await ask("set", SET)).status).toBe(403);
    expect((await ask("list", { project: "cwa-takeover" })).status).toBe(403);
    expect(toVercel()).toHaveLength(0);
    expect(toDb()).toHaveLength(0);
  });
});

describe("reading", () => {
  test("lists the team's projects", async () => {
    const out = await ask("projects", {});
    expect(out.body.projects).toEqual(["cwa-takeover", "takeover-b2b"]);
    expect(toVercel()[0].url).toContain("slug=codewithali");
    expect(toVercel()[0].auth).toBe("Bearer vercel-token");
  });
  test("lists a project's variables by name, and passes no value on", async () => {
    const out = await ask("list", { project: "cwa-takeover" });
    expect(out.body.names).toEqual([{ key: "ANTHROPIC_API_KEY", targets: ["production"], updatedAt: null }, { key: "STRIPE_SECRET_KEY", targets: ["production"], updatedAt: new Date(1796000000000).toISOString() }]);
    expect(out.text).not.toContain("must-not-be-passed-on");
  });
});

describe("setting a variable", () => {
  test("the value goes to Vercel as sensitive, and to nowhere else", async () => {
    const out = await ask("set", SET);
    expect(out.status).toBe(200);
    const sent = toVercel();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain("/v10/projects/cwa-takeover/env?upsert=true");
    expect(JSON.parse(sent[0].body)).toMatchObject({ key: "GOOGLE_PLACES_KEY", value: SECRET, type: "sensitive", target: ["production"] });
    // It is recorded: what, where, who. Never the value, and the answer does not carry it either.
    const [row] = toDb();
    expect(JSON.parse(row.body)).toMatchObject({ project: "cwa-takeover", key: "GOOGLE_PLACES_KEY", targets: ["production"], status: "done", requested_by: "ali", done_by: "ali" });
    expect(row.body).not.toContain(SECRET);
    expect(out.text).not.toContain(SECRET);
  });
  test("a set that carries out a request finishes that request's row", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    await ask("set", { ...SET, request_id: id });
    const [row] = toDb();
    expect(row.method).toBe("PATCH");
    expect(row.url).toContain(`vault_pushes?id=eq.${id}`);
    expect(JSON.parse(row.body).requested_by).toBeUndefined();
  });
  test("a refusal from Vercel is recorded and passed on with the value taken out of it", async () => {
    world.vercelStatus = 400;
    world.vercelBody = { error: { message: `The value ${SECRET} is not allowed for this project.` } };
    const out = await ask("set", SET);
    expect(out.status).toBe(502);
    expect(out.body.error).toBe("The value [value] is not allowed for this project.");
    expect(JSON.parse(toDb()[0].body)).toMatchObject({ status: "failed", error: "The value [value] is not allowed for this project." });
    for (const c of toDb()) expect(c.body).not.toContain(SECRET);
  });
  test("a bad name, an empty value, or nowhere to apply it is refused before Vercel is asked", async () => {
    expect((await ask("set", { ...SET, key: "google places key" })).status).toBe(400);
    expect((await ask("set", { ...SET, key: "lowercase_name" })).status).toBe(400);
    expect((await ask("set", { ...SET, value: "  " })).status).toBe(400);
    expect((await ask("set", { ...SET, targets: ["development"] })).status).toBe(400);
    expect((await ask("set", { ...SET, project: "../other" })).status).toBe(400);
    expect(toVercel()).toHaveLength(0);
  });
});
