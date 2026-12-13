/**
 * GET /api/cron/leads-send
 *
 * Vercel Cron target, on weekday mornings (see vercel.json). Sends the cold emails a founder said yes to,
 * through the founder's own Gmail, with no desktop open. At most five a day, oldest first.
 *
 * It writes nothing and chooses nothing: it carries out a yes already given on each draft (`approved_at`),
 * unless sending without one has been turned on in `outreach_state`, which starts off.
 *
 * It stops itself, says why on the founders' phones, and stays stopped until `outreach_state.paused` is
 * cleared by hand, when:
 *   an email sent earlier has bounced (the address is marked never to be written to again)
 *   Gmail refuses a send, for any reason: a limit, a warning, a bad address. Nothing is retried.
 *
 * A draft is checked once more before it goes: one with no sign-off, no postal address, no way out, or a
 * claim it may not make is held and not sent.
 *
 * Gmail is reached through the Takeover B2B site, which holds the connection (its /api/gmail/send and
 * /api/gmail/bounces). Each request to it is signed with EMAIL_HMAC_SECRET (src/lib/signOut.ts), which the
 * B2B site checks before it sends anything.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends.
 * Query: ?dry=1 lists what would go out and changes nothing.
 *
 * Needs in the database: migrations/leads_03.sql (in the desktop repo).
 * Env: CRON_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE, OUTREACH_GMAIL_URL (the B2B site's address),
 *      OUTREACH_SENDER_SUPA_ID (whose Gmail sends), OUTREACH_COMPANY_NAME (their company, as the app names it),
 *      EMAIL_HMAC_SECRET (signs the requests to the B2B site; this site already has it).
 */

import { timingSafeEqual } from "node:crypto";
import { db } from "../../stripe/shared";
import { countOf, recordJob } from "../../../../lib/jobRuns";
import { draftFaults } from "../../../../lib/leads";
import { SENDER, cronAuthorized, dayStart, toSend, type Sendable } from "../../../../lib/outreach";
import { pushToPhones } from "../../../../lib/push";
import { recordEvent } from "../../../../lib/events";
import { signedBody } from "../../../../lib/signOut";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Asks the B2B site's Gmail door for something.
 * @param path Which door: "send" or "bounces".
 * @param body What to send it, without who is asking.
 * @returns What it answered, or the reason it refused.
 */
async function gmail(path: "send" | "bounces", body: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const signed = signedBody({ user_supa_id: process.env.OUTREACH_SENDER_SUPA_ID, company_name: process.env.OUTREACH_COMPANY_NAME ?? "", ...body }, process.env.EMAIL_HMAC_SECRET, new Date());
    const res = await fetch(`${(process.env.OUTREACH_GMAIL_URL ?? "").replace(/\/$/, "")}/api/gmail/${path}`, { method: "POST", headers: { "Content-Type": "application/json", "TakeOver-App": "true", ...signed.headers }, body: signed.raw });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return res.ok ? { ok: true, data } : { ok: false, error: String(data.error ?? `Gmail answered ${res.status}.`) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Gmail could not be reached." };
  }
}

/**
 * Stops sending, and says why on the founders' phones.
 * @param reason Why, in a sentence.
 */
async function pause(reason: string): Promise<void> {
  await db("PATCH", "outreach_state?id=eq.1", { paused: reason.slice(0, 400), updated_at: new Date().toISOString() });
  await pushToPhones({ title: "Outreach has stopped sending", body: reason.slice(0, 170), url: "/app?go=outreach", tag: "leads-paused" });
}

export async function GET(req: Request): Promise<Response> {
  if (!cronAuthorized(req, timingSafeEqual)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  if (!process.env.OUTREACH_GMAIL_URL || !process.env.OUTREACH_SENDER_SUPA_ID) {
    await recordJob("leads-send", false, "OUTREACH_GMAIL_URL and OUTREACH_SENDER_SUPA_ID are not set on the website");
    return Response.json({ waiting: "OUTREACH_GMAIL_URL and OUTREACH_SENDER_SUPA_ID are not set on the website. The drafts are kept." });
  }
  const now = new Date();
  let state: { auto: boolean; paused: string | null } | undefined;
  let drafted: Sendable[];
  let recent: { id: string; email: string | null; business: string | null; sent_at: string }[];
  try {
    state = (await db<{ auto: boolean; paused: string | null }>("GET", "outreach_state?select=auto,paused&id=eq.1"))[0];
    drafted = await db<Sendable>("GET", "leads?select=id,business,email,stage,kind,draft_subject,draft_body,do_not_contact,call_only,approved_at,created_at&kind=eq.lead&stage=eq.drafted&order=created_at.asc&limit=200");
    recent = await db("GET", `leads?select=id,email,business,sent_at&stage=eq.sent&do_not_contact=eq.false&sent_at=gte.${encodeURIComponent(new Date(now.getTime() - 14 * 86_400_000).toISOString())}&order=sent_at.asc&limit=200`);
  } catch (e) {
    return Response.json({ error: `${e instanceof Error ? e.message : "The database could not be read."} Has migrations/leads_03.sql been run?` }, { status: 500 });
  }
  if (!state) return Response.json({ error: "outreach_state has no row. Run migrations/leads_03.sql." }, { status: 500 });
  if (state.paused) {
    if (!dry) await recordJob("leads-send", true, `Stopped: ${state.paused}`);
    return Response.json({ paused: state.paused });
  }
  const sentToday = recent.filter((l) => l.sent_at >= dayStart(now)).length;
  const due = toSend(drafted, sentToday, state.auto);
  if (dry) return Response.json({ dry: true, auto: state.auto, sentToday, due: due.map((d) => ({ business: d.business, to: d.email, subject: d.draft_subject })) });

  // An email that bounced means the list or the sender has a problem: look before sending more.
  if (recent.length) {
    const bounced = await gmail("bounces", { since_iso: recent[0].sent_at, limit: 50 });
    if (bounced.ok) {
      const failed = new Set(((bounced.data.bounces as { failed_email?: string }[] | undefined) ?? []).map((b) => (b.failed_email ?? "").toLowerCase()));
      const hit = recent.filter((l) => l.email && failed.has(l.email.toLowerCase()));
      if (hit.length) {
        for (const l of hit) await db("PATCH", `leads?id=eq.${l.id}`, { do_not_contact: true, notes: "The email to this address bounced. Never written to again.", updated_at: now.toISOString() });
        const reason = `The email to ${hit.map((l) => l.business ?? l.email).join(", ")} bounced. Nothing more was sent.`;
        await pause(reason);
        await recordJob("leads-send", false, reason);
        return Response.json({ paused: reason });
      }
    }
  }

  let sent = 0;
  const held: string[] = [];
  for (const lead of due) {
    const faults = draftFaults(lead.draft_body!, SENDER);
    if (faults.length) {
      await db("PATCH", `leads?id=eq.${lead.id}`, { approved_at: null, notes: `Held, not sent: ${faults.join(", ")}.`, updated_at: new Date().toISOString() });
      held.push(lead.business ?? lead.email!);
      continue;
    }
    const out = await gmail("send", { to: lead.email, subject: lead.draft_subject, body: lead.draft_body });
    if (!out.ok) {
      const reason = `The email to ${lead.business ?? lead.email} did not go: ${out.error} Nothing was retried and the rest are held.`;
      await pause(reason);
      await recordJob("leads-send", false, `${sent} sent, then stopped: ${out.error}`);
      return Response.json({ sent, paused: reason });
    }
    await db("PATCH", `leads?id=eq.${lead.id}`, { stage: "sent", sent_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    sent++;
  }
  const waiting = drafted.filter((l) => !l.call_only && !l.do_not_contact && !l.approved_at).length;
  await recordJob("leads-send", true, `${sent ? `${countOf(sent, "email")} sent` : "Nothing to send"}${held.length ? `, ${held.length} held` : ""}${!state.auto && waiting ? `, ${countOf(waiting, "draft")} waiting for a yes` : ""}`);
  if (sent) await recordEvent({ kind: "outreach.sent", title: `${countOf(sent, "outreach email")} sent`, detail: `${sentToday + sent} of 5 today.`, link: "/sales", ref: `outreach-sent:${new Date().toISOString().slice(0, 13)}` });
  if (sent) await pushToPhones({ title: `${countOf(sent, "outreach email")} sent`, body: `${sentToday + sent} of 5 today.${held.length ? ` ${held.length} held.` : ""}`, url: "/app?go=outreach", tag: "leads-send" });
  return Response.json({ sent, held, sentToday: sentToday + sent });
}
