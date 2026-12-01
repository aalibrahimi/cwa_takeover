/**
 * POST and DELETE /api/push/subscribe
 *
 * Turns notifications on or off for one phone. The phone app sends the subscription its browser was given
 * (an address at Apple's or Google's push service, a public key and a secret) and it is kept in the
 * push_subscriptions table, against the person who is signed in.
 *
 * Auth: the Supabase access token of the signed-in person, as a bearer token. Only the CEO and COO for now,
 * the same people the app is limited to.
 *
 * POST body:   { "endpoint": "https://...", "keys": { "p256dh": "...", "auth": "..." } }
 * DELETE body: { "endpoint": "https://..." }
 *
 * Responses: 200 { "status": "ok" } · 400 bad body · 401 not signed in · 403 not a founder · 502 the database refused
 *
 * Needs in the database: migrations/phone_01_push.sql (in the desktop repo).
 */

import { FOUNDER_RANK, appUser } from "../../../../lib/appAuth";
import { UpstreamError, db } from "../../stripe/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A push service address, or null if the value is not one. Only https, and only the services browsers use.
 * @param v The value from the body.
 */
function endpointOf(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 1000) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && /(^|\.)(push\.apple\.com|googleapis\.com|mozilla\.com|windows\.com|notify\.windows\.com)$/i.test(u.hostname) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Handles both methods: checks who is asking, then saves or removes the subscription.
 * @param req The request.
 * @param remove True for DELETE.
 */
async function handle(req: Request, remove: boolean): Promise<Response> {
  const user = await appUser(req);
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  if (user.rank < FOUNDER_RANK) return Response.json({ error: "The phone app is limited to the CEO and COO for now." }, { status: 403 });

  let body: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Body is not valid JSON." }, { status: 400 });
  }
  const endpoint = endpointOf(body.endpoint);
  if (!endpoint) return Response.json({ error: "`endpoint` must be a push service address." }, { status: 400 });

  try {
    if (remove) {
      await db("DELETE", `push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}&user_id=eq.${user.id}`);
      return Response.json({ status: "ok" });
    }
    const p256dh = typeof body.keys?.p256dh === "string" && /^[\w-]{80,100}$/.test(body.keys.p256dh) ? body.keys.p256dh : null;
    const auth = typeof body.keys?.auth === "string" && /^[\w-]{16,32}$/.test(body.keys.auth) ? body.keys.auth : null;
    if (!p256dh || !auth) return Response.json({ error: "`keys.p256dh` and `keys.auth` are required." }, { status: 400 });
    // The same phone asking again replaces its old row.
    await db("DELETE", `push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`);
    await db("POST", "push_subscriptions", { user_id: user.id, username: user.username, endpoint, p256dh, auth });
    return Response.json({ status: "ok" });
  } catch (e) {
    const detail = e instanceof UpstreamError ? e.message : e instanceof Error ? e.message : String(e);
    return Response.json({ error: "The subscription could not be saved. Has migrations/phone_01_push.sql been run?", providerCode: detail }, { status: 502 });
  }
}

export const POST = (req: Request) => handle(req, false);
export const DELETE = (req: Request) => handle(req, true);
