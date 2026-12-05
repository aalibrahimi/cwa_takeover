/**
 * POST /api/billing/now
 *
 * Lets a founder, from the Takeover desktop app, bill a client without waiting for Friday, or send again the
 * invoice a failed run already raised. Unlike /api/billing/run this one really bills: it raises an invoice
 * and emails the client.
 *
 *   "bill"   Bills whatever the client has unbilled right now, whether or not it is their Friday and whether
 *            or not automatic billing is switched on for them. The same steps as the Friday job.
 *   "retry"  Sends the invoice the client's last failed run raised. Nothing new is raised.
 *
 * Auth, both required:
 *   1. The signed request every app route uses (see ../../email/signedRequest.ts). The signing secret is in
 *      every Takeover build, so it only proves the request came from the app.
 *   2. `x-user-token`: the Supabase access token of the person signed in to the app. It is checked with
 *      Supabase, and the person must be the CEO or COO (rank 99 or above in the employee table).
 *
 * Body:      { "clientId": "<uuid>", "mode": "bill" | "retry" }
 *
 * Responses:
 *   200 { "status": "ok", "result": { client, status, invoiceId, minutes, amountCents, detail } }
 *   400 { "error": "..." }      bad body
 *   401 { "message": "..." }    signature or timestamp; or { "error": "..." } for no valid sign-in
 *   403 { "error": "..." }      signed in, not a founder
 *   404 { "error": "..." }      no such client
 *   502 { "error": "...", "providerCode": "..." }   the database refused
 */

import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { readSignedBody } from "../../email/signedRequest";
import { UpstreamError } from "../../stripe/shared";
import { FOUNDER_RANK, userFromToken } from "../../../../lib/appAuth";
import { retryClient, runWeeklyBilling } from "../../../../lib/billing/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const app = new Hono().basePath("/api/billing");

app.use("/*", logger());
// Access is gated by the signature and the sign-in, not by origin: the Tauri webview's origin differs between dev and an installed build.
app.use("/*", cors({ origin: "*", allowHeaders: ["Content-Type", "Authorization", "timestamp", "x-user-token"], allowMethods: ["POST", "OPTIONS"], maxAge: 600 }));

app.post("/now", async (c) => {
  const rawBody = await readSignedBody(c);

  const user = await userFromToken(c.req.header("x-user-token")?.trim());
  if (!user) return c.json({ error: "Sign in to the app again, then retry." }, 401);
  if (user.rank < FOUNDER_RANK) return c.json({ error: "Only the CEO or COO can bill a client." }, 403);

  let body: { clientId?: unknown; mode?: unknown };
  try {
    body = JSON.parse(rawBody) as typeof body;
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  const clientId = typeof body.clientId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.clientId) ? body.clientId : null;
  if (!clientId) return c.json({ error: "`clientId` must be a client's id." }, 400);
  if (body.mode !== "bill" && body.mode !== "retry") return c.json({ error: '`mode` must be "bill" or "retry".' }, 400);

  try {
    if (body.mode === "retry") {
      const result = await retryClient(clientId);
      if (!result.client) return c.json({ error: "There is no client with that id." }, 404);
      console.log("[billing-now] retry by", user.username, JSON.stringify(result));
      return c.json({ status: "ok", result });
    }
    const out = await runWeeklyBilling({ dry: false, onlyClientId: clientId, force: true, now: new Date() });
    if (!out.results.length) return c.json({ error: "There is no client with that id." }, 404);
    console.log("[billing-now] bill by", user.username, JSON.stringify(out.results[0]));
    return c.json({ status: "ok", periodEnd: out.periodEnd, result: out.results[0] });
  } catch (e) {
    if (e instanceof UpstreamError) return c.json({ error: "The database refused the request.", providerCode: e.message }, 502);
    return c.json({ error: e instanceof Error ? e.message : "The run failed." }, 500);
  }
});

export const POST = handle(app);
export const OPTIONS = handle(app);
