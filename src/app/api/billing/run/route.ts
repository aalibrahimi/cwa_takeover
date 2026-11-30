/**
 * POST /api/billing/run
 *
 * Lets the Takeover desktop app look at automatic billing for one client without waiting for Friday, and
 * without being able to bill anyone. Two things can be asked for:
 *
 *   "preview"  Works out what the next run would do for the client: the hours, the total, or the reason
 *              nothing would go out. Changes nothing. Works whether the client is switched on or not.
 *   "test"     Emails a test invoice, with the PDF, to one of the founders. It is built from the same hours
 *              and looks like the real one, marked as a test, with no invoice number and no pay button.
 *              Nothing is raised, no hours are marked, no payment link is made, nothing is recorded, and the
 *              client is not emailed.
 *
 * Auth: the same signed request as the email routes (see ../../email/signedRequest.ts).
 *
 * The signing secret is built into the desktop app, so a signature only proves "this came from a Takeover
 * build". The route is therefore kept narrow. It cannot run the real billing: that is the cron route, behind
 * CRON_SECRET. A test can only be addressed to a founder: `to` must be the email of someone at rank 99 or
 * above in the employee table, so this cannot be used to send mail to anyone else.
 *
 * Body:      { "clientId": "<uuid>", "mode": "preview" | "test", "to": "founder@example.com" }   (`to` for "test" only)
 *
 * Responses:
 *   200 { "status": "ok", "periodEnd": "2026-12-04", "result": { client, status, minutes, amountCents, detail } }
 *   400 { "error": "..." }      bad body
 *   401 { "message": "..." }    signature or timestamp
 *   403 { "error": "..." }      `to` is not a founder's address
 *   404 { "error": "..." }      no such client
 *   502 { "error": "...", "providerCode": "..." }   the database refused
 */

import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { readSignedBody } from "../../email/signedRequest";
import { UpstreamError } from "../../stripe/shared";
import { founderEmails, runWeeklyBilling } from "../../../../lib/billing/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const app = new Hono().basePath("/api/billing");

app.use("/*", logger());
// Access is gated by the signature, not by origin: the Tauri webview's origin differs between dev and an installed build.
app.use("/*", cors({ origin: "*", allowHeaders: ["Content-Type", "Authorization", "timestamp"], allowMethods: ["POST", "OPTIONS"], maxAge: 600 }));

app.post("/run", async (c) => {
  const rawBody = await readSignedBody(c);

  let body: { clientId?: unknown; mode?: unknown; to?: unknown };
  try {
    body = JSON.parse(rawBody) as typeof body;
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  const clientId = typeof body.clientId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.clientId) ? body.clientId : null;
  if (!clientId) return c.json({ error: "`clientId` must be a client's id." }, 400);
  if (body.mode !== "preview" && body.mode !== "test") return c.json({ error: '`mode` must be "preview" or "test".' }, 400);

  let testTo: string | undefined;
  if (body.mode === "test") {
    const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
    if (!to) return c.json({ error: "`to` is required for a test: the founder's address to send it to." }, 400);
    if (!(await founderEmails()).includes(to)) return c.json({ error: "A test invoice can only be sent to the CEO or COO's own address." }, 403);
    testTo = to;
  }

  try {
    // A preview is a dry run. A test is not dry (it sends one email) but writes nothing: see billClient.
    const out = await runWeeklyBilling({ dry: body.mode === "preview", onlyClientId: clientId, includeOff: true, testTo, now: new Date() });
    if (!out.results.length) return c.json({ error: "There is no client with that id." }, 404);
    return c.json({ status: "ok", periodEnd: out.periodEnd, result: out.results[0] });
  } catch (e) {
    if (e instanceof UpstreamError) return c.json({ error: "The database refused the request. Has migrations/billing_auto_01.sql been run?", providerCode: e.message }, 502);
    return c.json({ error: e instanceof Error ? e.message : "The run failed." }, 500);
  }
});

export const POST = handle(app);
export const OPTIONS = handle(app);
