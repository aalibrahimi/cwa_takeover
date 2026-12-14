/**
 * GET /api/cron/receipts
 *
 * Vercel Cron target, once a day (see vercel.json). Keeps the Money page's costs card up to date by itself:
 * asks the Takeover B2B site for receipt emails from a fixed list of billing senders, reads who was paid and
 * how much, and stores each new payment in `business_expenses`.
 *
 * It only reads mail, and only from the senders listed in the B2B site's /api/gmail/receipts: this job
 * cannot widen that list. It sends nothing, changes no row that exists and stores no email text. A receipt
 * already held (by its email ID, or the same service and amount within a day) is left alone, and one with no
 * amount in it is counted and left out, never guessed.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends.
 * Query: ?dry=1 lists what would be stored and changes nothing.
 * Responses: 200 { added, unread }, 200 { waiting } when the Gmail address is not set, 401 without the
 *            secret, 502 when Gmail or the database refuses.
 * Needs in the database: migrations/expenses_01.sql and expenses_02_card.sql (in the desktop repo). Of a card,
 * only the last four digits a receipt prints are stored.
 * Env: CRON_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE, and the three leads-send already uses:
 *      OUTREACH_GMAIL_URL (the B2B site's address), OUTREACH_SENDER_SUPA_ID (whose Gmail is read),
 *      OUTREACH_COMPANY_NAME.
 */

import { timingSafeEqual } from "node:crypto";
import { db } from "../../stripe/shared";
import { recordEvent } from "../../../../lib/events";
import { countOf, recordJob } from "../../../../lib/jobRuns";
import { cronAuthorized } from "../../../../lib/outreach";
import { dollars, newExpenses, readSince, type KnownExpense, type ReceiptMail } from "../../../../lib/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Asks the B2B site for the receipt emails since a moment.
 * @param sinceIso How far back to look.
 * @returns The emails, or the reason it refused.
 */
async function receiptsSince(sinceIso: string): Promise<{ ok: true; mails: ReceiptMail[] } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${(process.env.OUTREACH_GMAIL_URL ?? "").replace(/\/$/, "")}/api/gmail/receipts`, { method: "POST", headers: { "Content-Type": "application/json", "TakeOver-App": "true" }, body: JSON.stringify({ user_supa_id: process.env.OUTREACH_SENDER_SUPA_ID, company_name: process.env.OUTREACH_COMPANY_NAME ?? "", since_iso: sinceIso, limit: 50 }) });
    const data = (await res.json().catch(() => ({}))) as { receipts?: ReceiptMail[]; error?: string };
    if (!res.ok) return { ok: false, error: String(data.error ?? `Gmail answered ${res.status}.`) };
    return { ok: true, mails: Array.isArray(data.receipts) ? data.receipts : [] };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Gmail could not be reached." };
  }
}

export async function GET(req: Request): Promise<Response> {
  if (!cronAuthorized(req, timingSafeEqual)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  if (!process.env.OUTREACH_GMAIL_URL || !process.env.OUTREACH_SENDER_SUPA_ID) {
    if (!dry) await recordJob("receipts", false, "OUTREACH_GMAIL_URL and OUTREACH_SENDER_SUPA_ID are not set on the website");
    return Response.json({ waiting: "OUTREACH_GMAIL_URL and OUTREACH_SENDER_SUPA_ID are not set on the website. No receipt was read." });
  }
  try {
    const known = await db<KnownExpense>("GET", "business_expenses?select=vendor,amount_cents,paid_on,mail_id&order=paid_on.desc&limit=2000");
    const got = await receiptsSince(readSince(known, new Date()));
    if (!got.ok) {
      if (!dry) await recordJob("receipts", false, `Gmail did not answer: ${got.error}`);
      return Response.json({ error: got.error }, { status: 502 });
    }
    const { add, unread } = newExpenses(got.mails, known);
    if (dry) return Response.json({ dry: true, read: got.mails.length, add, unread });

    const added: string[] = [];
    for (const e of add) {
      try {
        await db("POST", "business_expenses", { vendor: e.vendor, amount_cents: e.amountCents, currency: "usd", paid_on: e.paidOn, cadence: e.cadence, what: e.what, source: "gmail", mail_id: e.mailId, card_last4: e.cardLast4 });
      } catch (err) {
        // The same email stored by another run in the meantime: the table refuses a second copy. Anything else stops the run.
        if (err instanceof Error && /duplicate|unique/i.test(err.message)) continue;
        throw err;
      }
      added.push(`${e.vendor} ${dollars(e.amountCents)}`);
      await recordEvent({ kind: "expense.read", title: `${e.vendor} charged ${dollars(e.amountCents)}`, detail: e.what ?? undefined, link: "/money", ref: e.mailId });
    }
    await recordJob("receipts", true, `${added.length ? `${countOf(added.length, "new receipt")}: ${added.join(", ")}` : "No new receipts"}${unread.length ? `, ${unread.length} could not be read` : ""}`);
    return Response.json({ added, unread });
  } catch (e) {
    const message = e instanceof Error ? e.message : "The run failed.";
    await recordJob("receipts", false, message);
    return Response.json({ error: message }, { status: 502 });
  }
}
