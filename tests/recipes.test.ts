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

process.env.CRON_SECRET = "c".repeat(32);
process.env.SUPABASE_URL = "https://db.example";
process.env.SUPABASE_SERVICE_ROLE = "service";
process.env.VERCEL_TOKEN = "vercel-token";
process.env.RECIPE_WAIT_MS = "0";
const WHERE = { GOOGLE_VAULT_PROJECT: "takeover-prod", GOOGLE_VAULT_PROJECT_NUMBER: "594109007342", GOOGLE_VAULT_IDENTITY: "takeover-vault@takeover-prod.iam.gserviceaccount.com" };
/** Vercel's identity token for this run. Short-lived, and not a stored secret. */
const BADGE = "eyJ.vercel-identity-token.sig";

type Json = Record<string, unknown>;
const MADE = "AIzaSy-made-by-google-in-the-test-0001";
const world = { calls: [] as { method: string; url: string; body: string }[], asked: [] as Json[], existing: ["STRIPE_SECRET_KEY"], googleRefuses: false, stsRefuses: false, noBadge: false };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init.method ?? "GET";
  world.calls.push({ method, url, body: String(init.body ?? "") });
  if (url.startsWith("https://db.example/rest/v1/vault_pushes") && method === "GET") return json(world.asked);
  if (url.startsWith("https://db.example/rest/v1/")) return json(method === "GET" ? [] : [{}], method === "GET" ? 200 : 201);
  if (url === "https://sts.googleapis.com/v1/token") return world.stsRefuses ? json({ error: "invalid_grant", error_description: "The audience in ID Token does not match the expected audience." }, 400) : json({ access_token: "federated-token" });
  if (url.startsWith("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/")) return json({ accessToken: "ya29.acting-as-the-vault" });
  if (url === "https://apikeys.googleapis.com/v2/projects/takeover-prod/locations/global/keys") return world.googleRefuses ? json({ error: { message: "Permission 'apikeys.keys.create' denied." } }, 403) : json({ name: "operations/akmf.1", done: false });
  if (url === "https://apikeys.googleapis.com/v2/operations/akmf.1") return json({ name: "operations/akmf.1", done: true, response: { name: "projects/1/locations/global/keys/k1" } });
  if (url === "https://apikeys.googleapis.com/v2/projects/1/locations/global/keys/k1/keyString") return json({ keyString: MADE });
  if (url.startsWith("https://api.vercel.com/v7/deployments")) return json({ deployments: [{ uid: "dpl_live" }] });
  if (url.startsWith("https://api.vercel.com/v13/deployments")) return json({ id: "dpl_new" });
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
  Object.assign(process.env, WHERE);
  Object.assign(world, { calls: [], asked: [], existing: ["STRIPE_SECRET_KEY"], googleRefuses: false, stsRefuses: false, noBadge: false });
});

const run = async (secret = process.env.CRON_SECRET!) => {
  const r = await route.GET(new Request("http://site/api/cron/vault-run", { headers: { authorization: `Bearer ${secret}`, ...(world.noBadge ? {} : { "x-vercel-oidc-token": BADGE }) } }));
  return { status: r.status, text: await r.clone().text(), body: (await r.json()) as { results: Json[]; deployed: Json[] } };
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
    // It signs in with Vercel's identity and no key file: the badge is shown to Google for this project's pool.
    const shown = JSON.parse(world.calls.find((c) => c.url === "https://sts.googleapis.com/v1/token")!.body) as Json;
    expect(shown).toMatchObject({ subjectToken: BADGE, audience: "//iam.googleapis.com/projects/594109007342/locations/global/workloadIdentityPools/vercel/providers/vercel" });
    expect(world.calls.some((c) => c.url.includes("/serviceAccounts/takeover-vault%40takeover-prod.iam.gserviceaccount.com:generateAccessToken"))).toBe(true);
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
  test("says what is missing, and passes on a refusal from Google in its own words", async () => {
    delete process.env.GOOGLE_VAULT_IDENTITY;
    world.asked = [ask({ recipe: "google-places-key" })];
    expect((await run()).body.results[0].error).toContain("needs GOOGLE_VAULT_IDENTITY");
    Object.assign(process.env, WHERE);
    world.noBadge = true;
    expect((await run()).body.results[0].error).toContain("no identity token");
    world.noBadge = false;
    world.stsRefuses = true;
    expect((await run()).body.results[0].error).toContain("did not accept Vercel's identity: The audience in ID Token does not match");
    world.stsRefuses = false;
    world.googleRefuses = true;
    expect((await run()).body.results[0]).toMatchObject({ status: "failed", error: "Permission 'apikeys.keys.create' denied." });
    expect(toVercelSet()).toHaveLength(0);
  });
});

describe("the signing secret", () => {
  const SIGNING = "h".repeat(40);
  test("is copied to the B2B site's project, in the one call to Vercel, and shown nowhere else", async () => {
    process.env.EMAIL_HMAC_SECRET = SIGNING;
    world.asked = [ask({ recipe: "b2b-signing-secret", project: "takeover-b2b" })];
    const out = await run();
    expect(out.body.results).toEqual([{ key: "EMAIL_HMAC_SECRET", project: "takeover-b2b", status: "done" }]);
    expect(JSON.parse(toVercelSet()[0].body)).toMatchObject({ key: "EMAIL_HMAC_SECRET", value: SIGNING, type: "sensitive" });
    expect(world.calls.filter((c) => c.body.includes(SIGNING))).toHaveLength(1);
    expect(out.text).not.toContain(SIGNING);
  });
  test("goes to no other project, and is not asked for when this site has none", async () => {
    process.env.EMAIL_HMAC_SECRET = SIGNING;
    world.asked = [ask({ recipe: "b2b-signing-secret", project: "some-client-site" })];
    expect((await run()).body.results[0]).toMatchObject({ status: "failed", error: "This recipe only sets the B2B site's project (takeover.systems). Ask for it on that project." });
    expect(toVercelSet()).toHaveLength(0);
    delete process.env.EMAIL_HMAC_SECRET;
    world.asked = [ask({ recipe: "b2b-signing-secret", project: "takeover-b2b" })];
    expect((await run()).body.results[0].error).toContain("needs EMAIL_HMAC_SECRET");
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
  test("a project that had something set is deployed again, once, from the build it is serving", async () => {
    world.asked = [ask({ key: "OUTREACH_GMAIL_URL", plain_value: "https://www.takeover.systems" }), ask({ id: "44444444-4444-4444-8444-444444444444", key: "OUTREACH_COMPANY_NAME", plain_value: "TakeOver Systems" })];
    const out = await run();
    expect(out.body.deployed).toEqual([{ project: "cwa-takeover", ok: true }]);
    const again = world.calls.filter((c) => c.url.startsWith("https://api.vercel.com/v13/deployments"));
    expect(again).toHaveLength(1);
    expect(JSON.parse(again[0].body)).toEqual({ name: "cwa-takeover", deploymentId: "dpl_live", target: "production" });
  });
  test("nothing is deployed when nothing was set", async () => {
    world.asked = [ask({ recipe: "make-me-a-stripe-key" })];
    expect((await run()).body.deployed).toEqual([]);
    expect(world.calls.filter((c) => c.url.includes("/deployments"))).toHaveLength(0);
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
