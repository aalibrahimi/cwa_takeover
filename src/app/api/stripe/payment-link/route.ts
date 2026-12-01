/**
 * POST /api/stripe/payment-link
 *
 * Makes (or returns) the Stripe payment link for one invoice, on behalf of
 * the Takeover desktop app. The Stripe secret key lives here, not in the app.
 *
 * Auth: the same signed request as the email routes (see ../../email/signedRequest.ts).
 *
 * The signing secret is built into the desktop app, so a signature only
 * proves "this came from a Takeover build". The route is therefore kept
 * narrow: the body carries an invoice number and nothing else. The amount,
 * the description and where the link is stored all come from the invoice
 * row in the database. The worst a forged request can do is create the
 * correct payment link for a real unpaid invoice.
 *
 * Body:      { "invoiceId": 12 }
 *
 * What it does:
 *   1. Reads the invoice. Refuses a paid invoice (409) and one for less than 50 cents (400, Stripe's minimum).
 *   2. If the invoice already has a link for the same amount, returns it ("reused": true). Nothing new is made.
 *   3. Otherwise creates a one-off Stripe price for the amount and a payment link for it that can be paid once,
 *      tagged with the invoice number so the webhook can find the invoice. Any older link for a different amount is switched off.
 *   4. Saves the link's id, address and amount on the invoice row.
 *
 * Responses:
 *   200 { "status": "ok", "url": "https://buy.stripe.com/...", "id": "plink_...", "amountCents": 35000, "reused": false }
 *   400 { "error": "..." }      bad body, or amount too small
 *   401 { "message": "..." }    signature or timestamp
 *   404 { "error": "..." }      no such invoice
 *   409 { "error": "..." }      the invoice is already paid
 *   502 { "error": "...", "providerCode": "..." }   Stripe or the database refused
 */

import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { readSignedBody } from "../../email/signedRequest";
import { ensurePaymentLink } from "../paymentLink";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const app = new Hono().basePath("/api/stripe");

app.use("/*", logger());
// Access is gated by the signature, not by origin: the Tauri webview's origin differs between dev and an installed build.
app.use("/*", cors({ origin: "*", allowHeaders: ["Content-Type", "Authorization", "timestamp"], allowMethods: ["POST", "OPTIONS"], maxAge: 600 }));

app.post("/payment-link", async (c) => {
  const rawBody = await readSignedBody(c);

  let invoiceId: number;
  try {
    invoiceId = Number((JSON.parse(rawBody) as { invoiceId?: unknown }).invoiceId);
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) return c.json({ error: "`invoiceId` must be a positive whole number." }, 400);

  const made = await ensurePaymentLink(invoiceId);
  if (!made.ok) return c.json({ error: made.error, ...(made.providerCode ? { providerCode: made.providerCode } : {}) }, made.status);
  return c.json({ status: "ok", url: made.url, id: made.id, amountCents: made.amountCents, reused: made.reused });
});

export const POST = handle(app);
export const OPTIONS = handle(app);
