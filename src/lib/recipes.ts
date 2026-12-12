/**
 * recipes.ts. Key recipes: each one makes a key at its provider and hands it straight to Vercel, so a key
 * can be made and put in place with nobody copying it, and no assistant or chat ever seeing it.
 *
 * A recipe is plain code. The key is made inside `make`, passed one step on to Vercel, and gone when the
 * function returns. It is never logged, saved or returned to a caller.
 *
 * The list here is the whole menu. A request for a recipe that is not on it does nothing, which is what
 * keeps anyone, person or program, from talking the vault into making an arbitrary key.
 *
 * To add one: write its `make`, list the environment variables it needs on this website, and add it to RECIPES.
 */

import { createSign } from "node:crypto";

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
   * @returns The key, or why it could not be made. The reason never carries a secret.
   */
  make: (project: string) => Promise<{ ok: true; value: string } | { ok: false; error: string }>;
}

/**
 * A short-lived access token for Google's APIs, from the service account in GOOGLE_SERVICE_ACCOUNT.
 * @returns The token and the service account's Google Cloud project, or why it could not be had.
 */
async function googleToken(): Promise<{ ok: true; token: string; project: string } | { ok: false; error: string }> {
  let account: { client_email?: string; private_key?: string; project_id?: string };
  try {
    account = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT ?? "") as typeof account;
  } catch {
    return { ok: false, error: "GOOGLE_SERVICE_ACCOUNT is not set on the website, or is not the service account's JSON." };
  }
  if (!account.client_email || !account.private_key || !account.project_id) return { ok: false, error: "GOOGLE_SERVICE_ACCOUNT is missing client_email, private_key or project_id." };
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: account.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 600 })}`;
  let assertion: string;
  try {
    assertion = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url")}`;
  } catch {
    return { ok: false, error: "The service account's private key could not be used to sign." };
  }
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString() });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
    if (!res.ok || !data.access_token) return { ok: false, error: `Google did not sign the service account in: ${data.error_description ?? res.status}` };
    return { ok: true, token: data.access_token, project: account.project_id };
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
 */
async function googleApiKey(label: string, services: string[]): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
  const auth = await googleToken();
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

/** The menu. */
export const RECIPES: Record<string, Recipe> = {
  "google-places-key": {
    title: "A Google key for Places API (New)",
    sets: "GOOGLE_PLACES_KEY",
    needs: ["GOOGLE_SERVICE_ACCOUNT"],
    make: (project) => googleApiKey(`takeover ${project} places`, ["places.googleapis.com"]),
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
