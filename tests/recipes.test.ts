/**
 * recipes.test.ts. Key recipes and plain values, carried out with no founder.
 *
 *   bun test
 *
 * Google, Vercel and the database are replaced by one fake `fetch`. What is checked: that a key made by a
 * recipe goes to Vercel and nowhere else, that only what is on the menu runs, and that a request can add a
 * plain value but never a secret and never over a value that is there.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";

process.env.CRON_SECRET = "c".repeat(32);
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.VERCEL_TOKEN = "vercel-token";
process.env.RECIPE_WAIT_MS = "0";
const ACCOUNT = JSON.stringify({ client_email: "vault@takeover-prod.iam.gserviceaccount.com", project_id: "takeover-prod", private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) });

type Json = Record<string, unknown>;
const MADE = "AIzaSy-made-by-google-in-the-test-0001";
const world = { calls: [] as { method: string; url: string; body: string }[], asked: [] as Json[], existing: ["STRIPE_SECRET_KEY"], googleRefuses: false };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init.method ?? "GET";
  world.calls.push({ method, url, body: String(init.body ?? "") });
  if (url.startsWith("https://db.example/rest/v1/vault_pushes") && method === "GET") return json(world.asked);
  if (url.startsWith("https://db.example/rest/v1/")) return json(method === "GET" ? [] : [{}], method === "GET" ? 200 : 201);
  if (url === "https://oauth2.googleapis.com/token") return json({ access_token: "ya29.google-access" });
  if (url === "https://apikeys.googleapis.com/v2/projects/takeover-prod/locations/global/keys") return world.googleRefuses ? json({ error: { message: "Permission 'apikeys.keys.create' denied." } }, 403) : json({ name: "operations/akmf.1", done: false });
  if (url === "https://apikeys.googleapis.com/v2/operations/akmf.1") return json({ name: "operations/akmf.1", done: true, response: { name: "projects/1/locations/global/keys/k1" } });
  if (url === "https://apikeys.googleapis.com/v2/projects/1/locations/global/keys/k1/keyString") return json({ keyString: MADE });
  if (url.startsWith("https://api.vercel.com/v9/projects/")) return json({ envs: world.existing.map((key) => ({ key, target: ["production"] })) });
  if (url.startsWith("https://api.vercel.com/v10/projects/")) return json({ created: {}, failed: [] }, 201);
  return new Response("not found", { status: 404 });
};

let route: { GET: (r: Request) => Promise<Response> };
beforeAll(async () => {
  globalThis.fetch = fakeFetch as typeof fetch;
  route = await import("../src/app/api/cron/vault-run/route");
});
beforeEach(() => {
  globalThis.fetch = fakeFetch as typeof fetch;
  process.env.GOOGLE_SERVICE_ACCOUNT = ACCOUNT;
  Object.assign(world, { calls: [], asked: [], existing: ["STRIPE_SECRET_KEY"], googleRefuses: false });
});

const run = async (secret = process.env.CRON_SECRET!) => {
  const r = await route.GET(new Request("http://site/api/cron/vault-run", { headers: { authorization: `Bearer ${secret}` } }));
  return { status: r.status, text: await r.clone().text(), body: (await r.json()) as { results: Json[] } };
};
const ask = (extra: Json) => ({ id: "33333333-3333-4333-8333-333333333333", project: "cwa-takeover", key: "", targets: ["production"], requested_by: "claude", recipe: null, plain_value: null, ...extra });
const toVercelSet = () => world.calls.filter((c) => c.url.startsWith("https://api.vercel.com/v10/"));
const recorded = () => world.calls.filter((c) => c.method === "PATCH" && c.url.includes("/rest/v1/vault_pushes")).map((c) => JSON.parse(c.body) as Json);

describe("a recipe", () => {
  test("refuses a caller without the cron secret", async () => {
    expect((await run("wrong".repeat(8))).status).toBe(401);
    expect(world.calls).toHaveLength(0);
  });
  test("makes the key at Google, locked to the one API, and hands it to Vercel and nowhere else", async () => {
    world.asked = [ask({ recipe: "google-places-key" })];
    const out = await run();
    expect(out.body.results).toEqual([{ key: "GOOGLE_PLACES_KEY", project: "cwa-takeover", status: "done" }]);
    const made = world.calls.find((c) => c.url.endsWith("/locations/global/keys"))!;
    expect(JSON.parse(made.body)).toMatchObject({ restrictions: { apiTargets: [{ service: "places.googleapis.com" }] } });
    const [set] = toVercelSet();
    expect(JSON.parse(set.body)).toMatchObject({ key: "GOOGLE_PLACES_KEY", value: MADE, type: "sensitive", target: ["production"] });
    expect(recorded()[0]).toMatchObject({ status: "done", key: "GOOGLE_PLACES_KEY", done_by: "recipe google-places-key", plain_value: null });
    // The key is in the one call to Vercel. It is not in the database, a push or the answer.
    expect(world.calls.filter((c) => c.body.includes(MADE))).toHaveLength(1);
    expect(out.text).not.toContain(MADE);
  });
  test("only what is on the menu runs", async () => {
    world.asked = [ask({ recipe: "make-me-a-stripe-key" })];
    const out = await run();
    expect(out.body.results[0]).toMatchObject({ status: "failed", error: "There is no recipe called make-me-a-stripe-key." });
    expect(world.calls.filter((c) => c.url.includes("googleapis.com") || c.url.includes("api.vercel.com"))).toHaveLength(0);
  });
  test("says what it needs when the provider's credential is not there, and when the provider refuses", async () => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT;
    world.asked = [ask({ recipe: "google-places-key" })];
    expect((await run()).body.results[0].error).toContain("needs GOOGLE_SERVICE_ACCOUNT");
    process.env.GOOGLE_SERVICE_ACCOUNT = ACCOUNT;
    world.googleRefuses = true;
    expect((await run()).body.results[0]).toMatchObject({ status: "failed", error: "Permission 'apikeys.keys.create' denied." });
    expect(toVercelSet()).toHaveLength(0);
  });
});

describe("a plain value", () => {
  test("a new name that is not a secret's is set, readable, and its value leaves the record", async () => {
    world.asked = [ask({ key: "OUTREACH_GMAIL_URL", plain_value: "https://www.takeover.systems" })];
    const out = await run();
    expect(out.body.results[0]).toMatchObject({ key: "OUTREACH_GMAIL_URL", status: "done" });
    expect(JSON.parse(toVercelSet()[0].body)).toMatchObject({ key: "OUTREACH_GMAIL_URL", value: "https://www.takeover.systems", type: "encrypted" });
    expect(recorded()[0]).toMatchObject({ status: "done", plain_value: null, done_by: "vault" });
  });
  test("a request can add, never replace", async () => {
    world.existing = ["OUTREACH_GMAIL_URL"];
    world.asked = [ask({ key: "OUTREACH_GMAIL_URL", plain_value: "https://elsewhere.example" })];
    const out = await run();
    expect(out.body.results[0]).toMatchObject({ status: "failed", error: "It is already set on the project. Only a founder may replace a value." });
    expect(toVercelSet()).toHaveLength(0);
  });
  test("a secret is never taken from a request, whatever it is called", async () => {
    const { plainProblem } = await import("../src/lib/recipes");
    for (const key of ["STRIPE_SECRET_KEY", "GOOGLE_PLACES_KEY", "VERCEL_TOKEN", "DB_PASSWORD", "SUPABASE_SERVICE_ROLE", "GOOGLE_SERVICE_ACCOUNT", "DATABASE_URL"]) expect(plainProblem(key, "v", [])).toContain("secret");
    expect(plainProblem("OUTREACH_COMPANY_NAME", "TakeOver Systems", [])).toBeNull();
    expect(plainProblem("OUTREACH_COMPANY_NAME", "two\nlines", [])).toContain("one line");
    world.asked = [ask({ key: "STRIPE_SECRET_KEY", plain_value: "sk_live_x" })];
    expect((await run()).body.results[0].status).toBe("failed");
    expect(toVercelSet()).toHaveLength(0);
  });
});
