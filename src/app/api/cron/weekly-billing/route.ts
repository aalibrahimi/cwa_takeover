/**
 * GET /api/cron/weekly-billing
 *
 * Vercel Cron target. Runs every Friday at 3 PM Pacific. Cron is in UTC and does not follow daylight saving,
 * so vercel.json starts it at 22:00 UTC (through ../weekly-billing-summer) and at 23:00 UTC, and whichever
 * is not 3 PM Pacific that week answers "not the hour" and does nothing. Bills every client that has automatic billing switched on in the Takeover desktop app
 * (client_accounts.auto_billing): raises the invoice from the unbilled hours, makes the Stripe payment
 * link, and emails the client the invoice with the PDF and the work it covers. What it does for one client,
 * and what happens when a step fails, is written at the top of src/lib/billing/run.ts. After a full run the
 * founders are emailed a summary of the week (src/lib/billing/summary.ts).
 *
 * Auth: Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. Anything else gets 401. There is no other
 * way in: this route raises invoices and emails clients, so it is not open to the desktop app's signed
 * requests.
 *
 * Query (both optional, for checking by hand with the same secret):
 *   ?dry=1          work out what would be billed and change nothing
 *   ?client=<uuid>  one client only
 *   ?force=1        run now, whatever the hour
 *
 * Needs in the database: migrations/billing_auto_01.sql (in the desktop repo).
 *
 * Env:
 *   CRON_SECRET, SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL), SUPABASE_SERVICE_ROLE,
 *   STRIPE_SECRET_KEY, RESEND_API_KEY (or RESEND_EMAIL_KEY)
 *   BILLING_COPY_TO   optional: addresses, comma separated, that get a blind copy of every invoice sent
 *
 * Response: 200 { "periodEnd": "2026-12-04", "dry": false, "results": [{ client, status, invoiceId, minutes, amountCents, detail }] }
 */

import { timingSafeEqual } from "node:crypto";
import { isBillingHour } from "../../../../lib/billing/rules";
import { runWeeklyBilling } from "../../../../lib/billing/run";
import { sendWeeklySummary } from "../../../../lib/billing/summary";
import { countOf, recordJob } from "../../../../lib/jobRuns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Whether the request carries the cron secret.
 * @param req The request.
 */
function authorized(req: Request): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return false;
  const got = m[1].trim();
  if (got.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  } catch {
    return false;
  }
}

export async function GET(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  // The schedule fires twice each Friday. Only the 3 PM Pacific one works, unless a person is asking by hand.
  const byHand = url.searchParams.get("dry") === "1" || !!url.searchParams.get("client") || url.searchParams.get("force") === "1";
  if (!byHand && !isBillingHour(new Date())) return Response.json({ skipped: "Not 3 PM Pacific on a Friday. The other schedule entry does this week's run." });
  try {
    const out = await runWeeklyBilling({ dry: url.searchParams.get("dry") === "1", onlyClientId: url.searchParams.get("client") ?? undefined, now: new Date() });
    console.log("[weekly-billing]", JSON.stringify(out));
    // The whole run, for real: the founders get the week in one email. Not for a dry run or a single client,
    // and not when every client was already handled, which means this is a repeat of a run that has reported.
    const repeat = out.results.length > 0 && out.results.every((r) => r.status === "already");
    if (!out.dry && !url.searchParams.get("client") && !repeat) await sendWeeklySummary(out.periodEnd, out.results, new Date());
    // The whole run records itself, so the desktop app can say when it last ran. A dry run or a single client is not the job.
    if (!out.dry && !url.searchParams.get("client")) {
      const sent = out.results.filter((r) => r.status === "sent").length;
      const failed = out.results.filter((r) => r.status === "failed").length;
      await recordJob("weekly-billing", failed === 0, failed ? `${countOf(failed, "invoice")} did not go out, ${sent} sent` : sent ? `${countOf(sent, "invoice")} sent` : "Nothing to bill");
    }
    return Response.json(out);
  } catch (e) {
    // Reaching here means the list of clients could not be read at all, e.g. the migration has not been run.
    console.error("[weekly-billing] run failed:", e);
    if (url.searchParams.get("dry") !== "1" && !url.searchParams.get("client")) await recordJob("weekly-billing", false, e instanceof Error ? e.message : "The run failed.");
    return Response.json({ error: e instanceof Error ? e.message : "The run failed." }, { status: 500 });
  }
}
