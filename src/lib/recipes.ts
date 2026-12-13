/**
 * recipes.ts. Key recipes: each one makes a key at its provider and hands it straight to Vercel, so a key
 * can be made and put in place with nobody copying it, and no assistant or chat ever seeing it.
 *
 * A recipe signs in to its provider with no stored key where the provider allows it: Google trusts this
 * project's own identity on Vercel (see googleToken). So there is no key file to make, paste or leak.
 *
 * A recipe is plain code. The key is made inside `make`, passed one step on to Vercel, and gone when the
 * function returns. It is never logged, saved or returned to a caller.
 *
 * The list here is the whole menu. A request for a recipe that is not on it does nothing, which is what
 * keeps anyone, person or program, from talking the vault into making an arbitrary key.
 *
 * To add one: write its `make`, list the environment variables it needs on this website, and add it to RECIPES.
 */

/** One recipe. */
export interface Recipe {
  /** What it does, in a few words, for the record and the phone. */
  title: string;
  /** The environment variable it sets. */
  sets: string;
  /** What this website must already have for the recipe to run. */
  needs: string[];
  /**
   * Makes the key at the provider.
   * @param project The Vercel project the key is for, used to name the key at the provider.
   * @param req The request being served. A recipe that signs in with no key file reads Vercel's identity token from it.
   * @returns The key, or why it could not be made. The reason never carries a secret.
   */
  make: (project: string, req?: Request) => Promise<{ ok: true; value: string } | { ok: false; error: string }>;
}

/** Where Google's side of the keyless sign-in lives. None of these is a secret: they are names and numbers. */
const GOOGLE = {
  /** The Google Cloud project keys are made in. */
  project: () => process.env.GOOGLE_VAULT_PROJECT ?? "",
  /** That project's number. */
  number: () => process.env.GOOGLE_VAULT_PROJECT_NUMBER ?? "",
  /** The service account that may make keys, by its email address. */
  identity: () => process.env.GOOGLE_VAULT_IDENTITY ?? "",
  /** The workload identity pool and its provider, as named in Google Cloud. */
  pool: "vercel",
  provider: "vercel",
};

/**
 * This deployment's identity token from Vercel: a short-lived statement, signed by Vercel, that the code
 * running is this project in this environment. It is not a stored secret and cannot be used after an hour.
 * @param req The request being served, which carries the token.
 */
function vercelIdentity(req: Request | undefined): string {
  const store = (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] as { get?: () => { headers?: Record<string, string> } | undefined } | undefined;
  return req?.headers.get("x-vercel-oidc-token") ?? store?.get?.()?.headers?.["x-vercel-oidc-token"] ?? process.env.VERCEL_OIDC_TOKEN ?? "";
}

/**
 * A short-lived access token for Google's APIs, had with no key file: Vercel's identity token is shown to
 * Google, which trusts it for this one project in production (a workload identity pool), and lets it act as
 * the vault's service account.
 * @param req The request being served, which carries Vercel's identity token.
 * @returns The token and the Google Cloud project, or why it could not be had.
 */
async function googleToken(req: Request | undefined): Promise<{ ok: true; token: string; project: string } | { ok: false; error: string }> {
  const subject = vercelIdentity(req);
  if (!subject) return { ok: false, error: "Vercel gave this run no identity token. Is OIDC federation on for the project, and is this running on Vercel?" };
  /**
   * Google's own words for a refusal.
   * @param data What it answered.
   * @param status The HTTP status.
   */
  const reason = (data: Record<string, unknown>, status: number) => String((data.error as { message?: string } | undefined)?.message ?? data.error_description ?? `Google answered ${status}.`).slice(0, 300);
  try {
    const sts = await fetch("https://sts.googleapis.com/v1/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grantType: "urn:ietf:params:oauth:grant-type:token-exchange", audience: `//iam.googleapis.com/projects/${GOOGLE.number()}/locations/global/workloadIdentityPools/${GOOGLE.pool}/providers/${GOOGLE.provider}`, scope: "https://www.googleapis.com/auth/cloud-platform", requestedTokenType: "urn:ietf:params:oauth:token-type:access_token", subjectTokenType: "urn:ietf:params:oauth:token-type:jwt", subjectToken: subject }) });
    const federated = (await sts.json().catch(() => ({}))) as { access_token?: string };
    if (!sts.ok || !federated.access_token) return { ok: false, error: `Google did not accept Vercel's identity: ${reason(federated as Record<string, unknown>, sts.status)}` };
    const as = await fetch(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(GOOGLE.identity())}:generateAccessToken`, { method: "POST", headers: { Authorization: `Bearer ${federated.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ scope: ["https://www.googleapis.com/auth/cloud-platform"], lifetime: "600s" }) });
    const acting = (await as.json().catch(() => ({}))) as { accessToken?: string };
    if (!as.ok || !acting.accessToken) return { ok: false, error: `Google did not let the site act as the vault's service account: ${reason(acting as Record<string, unknown>, as.status)}` };
    return { ok: true, token: acting.accessToken, project: GOOGLE.project() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Google could not be reached." };
  }
}

/** How long to wait between asks while Google makes a key. Tests set it to nothing. */
const GOOGLE_WAIT_MS = Number(process.env.RECIPE_WAIT_MS ?? 1500);

/**
 * Makes a Google API key that only works for the given APIs.
 * @param label The key's name in Google Cloud.
 * @param services The APIs it may call, e.g. "places.googleapis.com".
 * @param req The request being served, which carries Vercel's identity token.
 */
async function googleApiKey(label: string, services: string[], req: Request | undefined): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
  const auth = await googleToken(req);
  if (!auth.ok) return auth;
  const headers = { Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json" };
  /**
   * Google's own words for a refusal.
   * @param data What it answered.
   * @param status The HTTP status.
   */
  const reason = (data: Record<string, unknown>, status: number) => String((data.error as { message?: string } | undefined)?.message ?? `Google answered ${status}.`).slice(0, 300);
  try {
    const made = await fetch(`https://apikeys.googleapis.com/v2/projects/${auth.project}/locations/global/keys`, { method: "POST", headers, body: JSON.stringify({ displayName: label.slice(0, 60), restrictions: { apiTargets: services.map((service) => ({ service })) } }) });
    let op = (await made.json().catch(() => ({}))) as { name?: string; done?: boolean; error?: { message?: string }; response?: { name?: string } };
    if (!made.ok || !op.name) return { ok: false, error: reason(op as Record<string, unknown>, made.status) };
    // Making a key takes Google a few seconds.
    for (let i = 0; i < 20 && !op.done; i++) {
      await new Promise((r) => setTimeout(r, GOOGLE_WAIT_MS));
      const res = await fetch(`https://apikeys.googleapis.com/v2/${op.name}`, { headers });
      op = (await res.json().catch(() => ({}))) as typeof op;
      if (!res.ok) return { ok: false, error: reason(op as Record<string, unknown>, res.status) };
    }
    if (!op.done) return { ok: false, error: "Google was still making the key after 30 seconds. Run the recipe again." };
    if (op.error || !op.response?.name) return { ok: false, error: String(op.error?.message ?? "Google did not make the key.").slice(0, 300) };
    const res = await fetch(`https://apikeys.googleapis.com/v2/${op.response.name}/keyString`, { headers });
    const got = (await res.json().catch(() => ({}))) as { keyString?: string };
    if (!res.ok || !got.keyString) return { ok: false, error: reason(got as Record<string, unknown>, res.status) };
    return { ok: true, value: got.keyString };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Google could not be reached." };
  }
}

/**
 * Reads a Supabase project's service key from Supabase's own management API, so it can be set on Vercel with
 * nobody copying it. Supabase has no keyless sign-in for this, so the recipe needs one thing a founder
 * pastes once: SUPABASE_ACCESS_TOKEN, an access token for the Supabase account. With it, the key of any
 * project on that account can be put in place by recipe.
 * @param ref The Supabase project's reference id, the part of its address before ".supabase.co".
 */
async function supabaseServiceKey(ref: string): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) return { ok: false, error: "SUPABASE_ACCESS_TOKEN is not set on the website. A founder pastes it in the Keys tile." };
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${token}` } });
    const body = (await res.json().catch(() => null)) as { name?: string; api_key?: string }[] | { message?: string } | null;
    if (!res.ok || !Array.isArray(body)) return { ok: false, error: String((body as { message?: string } | null)?.message ?? `Supabase answered ${res.status}.`).slice(0, 300) };
    const key = body.find((k) => k.name === "service_role")?.api_key;
    return key ? { ok: true, value: key } : { ok: false, error: "Supabase listed no service key for that project." };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Supabase could not be reached." };
  }
}

/** What the B2B site's Vercel project may be called. The signing secret is copied there and to no other project. */
const B2B_PROJECT = /b2b|takeover[-_.]?(site|systems)/i;

/** The menu. */
export const RECIPES: Record<string, Recipe> = {
  "b2b-signing-secret": {
    title: "This site's request-signing secret, copied to the B2B site so it refuses unsigned Gmail sends",
    sets: "EMAIL_HMAC_SECRET",
    // The secret this site already holds. Nothing new is made: it is handed one step on, to Vercel.
    needs: ["EMAIL_HMAC_SECRET"],
    make: async (project) => (B2B_PROJECT.test(project) ? { ok: true, value: process.env.EMAIL_HMAC_SECRET ?? "" } : { ok: false, error: "This recipe only sets the B2B site's project (takeover.systems). Ask for it on that project." }),
  },
  "google-places-key": {
    title: "A Google key for Places API (New)",
    sets: "GOOGLE_PLACES_KEY",
    // Names and numbers, not secrets. The sign-in itself uses no stored key.
    needs: ["GOOGLE_VAULT_PROJECT", "GOOGLE_VAULT_PROJECT_NUMBER", "GOOGLE_VAULT_IDENTITY"],
    make: (project, req) => googleApiKey(`takeover ${project} places`, ["places.googleapis.com"], req),
  },
  "supabase-paperdesk-key": {
    title: "The service key of the PhantomForge Supabase project, for the Paperdesk widget",
    sets: "PAPERDESK_SUPABASE_KEY",
    needs: ["SUPABASE_ACCESS_TOKEN"],
    // The project's reference id is part of its public address, not a secret.
    make: () => supabaseServiceKey("rqqhaqgelcagsdggjebx"),
  },
  "google-maps-key": {
    title: "A Google key for pictures of the map (Maps Static API)",
    sets: "GOOGLE_MAPS_KEY",
    needs: ["GOOGLE_VAULT_PROJECT", "GOOGLE_VAULT_PROJECT_NUMBER", "GOOGLE_VAULT_IDENTITY"],
    make: (project, req) => googleApiKey(`takeover ${project} maps`, ["static-maps-backend.googleapis.com"], req),
  },
};

/** Names that are secrets by their look. A value for one of these is never taken from a request: it comes from a recipe, or a founder pastes it. */
export const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|CREDENTIAL|SERVICE_ACCOUNT|DATABASE_URL|_DSN$|SERVICE_ROLE/;

/**
 * Why a plain value asked for in a request may not be set, or null when it may: the name must not look like
 * a secret's, the value must be short and on one line, and the name must be new on the project.
 * @param key The variable's name.
 * @param value The value asked for.
 * @param existing The names already set on the project.
 */
export function plainProblem(key: string, value: string, existing: string[]): string | null {
  if (SECRET_NAME.test(key)) return "That name is a secret's. A founder pastes it in the Keys tile, or a recipe makes it.";
  if (!value.trim() || value.length > 500 || /[\r\n]/.test(value)) return "A plain value must be one line of at most 500 characters.";
  if (existing.includes(key)) return "It is already set on the project. Only a founder may replace a value.";
  return null;
}
