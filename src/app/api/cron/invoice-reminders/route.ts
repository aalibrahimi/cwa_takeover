/**
 * GET /api/cron/invoice-reminders
 *
 * Vercel Cron target. Runs every day at 17:00 UTC (see vercel.json): 9 AM Pacific in winter, 10 AM in
 * summer. Reminds clients about unpaid invoices: once after 7 days, once more after 14, then it stops and
 * tells the founders. Only invoices linked to a client with reminders switched on in the Takeover desktop
 * app are ever reminded. The rules are at the top of src/lib/billing/reminders.ts.
 *
 * Auth: Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. Anything else gets 401.
 *
 * Query (optional, for checking by hand with the same secret):
 *   ?dry=1   list what would be sent and change nothing
 *
 * Needs in the database: migrations/clients_hub_09.sql (in the desktop repo).
 * Env: CRON_SECRET, SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL), SUPABASE_SERVICE_ROLE, STRIPE_SECRET_KEY, RESEND_API_KEY.
 *
 * Response: 200 { "dry": false, "results": [{ invoiceId, client, status, detail }] }
 */

import { timingSafeEqual } from "node:crypto";
import { runInvoiceReminders } from "../../../../lib/billing/reminders";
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
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  try {
    const out = await runInvoiceReminders({ dry, now: new Date() });
    console.log("[invoice-reminders]", JSON.stringify(out));
    if (!dry) {
      const sent = out.results.filter((r) => r.status === "reminded" || r.status === "last_reminder").length;
      const failed = out.results.filter((r) => r.status === "failed").length;
      await recordJob("invoice-reminders", failed === 0, failed ? `${countOf(failed, "reminder")} did not go out, ${sent} sent` : sent ? `${countOf(sent, "reminder")} sent` : "Nothing to remind");
    }
    return Response.json(out);
  } catch (e) {
    console.error("[invoice-reminders] run failed:", e);
    if (!dry) await recordJob("invoice-reminders", false, e instanceof Error ? e.message : "The run failed.");
    return Response.json({ error: e instanceof Error ? e.message : "The run failed." }, { status: 500 });
  }
}
