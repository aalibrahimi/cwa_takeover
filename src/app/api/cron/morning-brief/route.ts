/**
 * GET /api/cron/morning-brief
 *
 * Vercel Cron target, once a morning (see vercel.json; 15:30 UTC is 7:30 AM in California in winter). Sends
 * the founders one push that says what the day holds, put together from what is already saved: the tasks
 * due, the sources that are not fine, the leads to call and the drafts to read, and what ran by itself since
 * yesterday morning: the jobs that failed, how many ran, and what Claude finished. One push for all of it,
 * never one a job. Tapping it opens Updates, where each job and each piece of work is listed.
 * It reads only. It sends nothing but the one push.
 *
 * `?dry=1` gives back the words without sending.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends.
 * Responses: 200 { title, body, sent }, 401 without the secret, 500 when the database refuses.
 * Env: CRON_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.
 */

import { timingSafeEqual } from "node:crypto";
import { cronAuthorized } from "../../../../lib/outreach";
import { pushToPhones } from "../../../../lib/push";
import { briefWords } from "../../../../lib/brief";
import { overnightOf, type ClaudeDid, type JobRun } from "../../../../lib/overnight";
import type { Widget } from "../../../../lib/widgets/types";
import { db } from "../../stripe/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * The day in California a moment falls on, as "2026-12-13".
 * @param at The moment.
 */
const dayOf = (at: Date) => at.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

export async function GET(req: Request): Promise<Response> {
  if (!cronAuthorized(req, timingSafeEqual)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const now = new Date();
  const today = dayOf(now);
  try {
    const from = new Date(now.getTime() - 24 * 3_600_000);
    const since = encodeURIComponent(from.toISOString());
    const [tasks, leads, snaps, runs, notes] = await Promise.all([
      db<{ deadline: string | null }>("GET", "cwa_todos?select=deadline&status=not.in.(done,archived)&assignee=cs.{Ali}&limit=500"),
      db<{ call_only: boolean | null; email: string | null; phone: string | null; draft_body: string | null; stage: string }>("GET", "leads?select=call_only,email,phone,draft_body,stage&kind=eq.lead&stage=in.(new,drafted)&do_not_contact=not.is.true&limit=300"),
      db<{ source: string; data: Widget }>("GET", "widget_snapshots?select=source,data&order=taken_at.desc&limit=40"),
      db<JobRun>("GET", `job_runs?select=job,ok,summary,ran_at&ran_at=gte.${since}&order=ran_at.desc&limit=1000`),
      // Claude's finished work is the smaller thing: the brief still goes out when it cannot be read.
      db<ClaudeDid>("GET", `claude_notes?select=title,at&kind=eq.did&at=gte.${since}&order=at.desc&limit=50`).catch(() => [] as ClaudeDid[]),
    ]);
    const due = tasks.filter((t) => t.deadline && /^\d{4}-\d\d-\d\d/.test(t.deadline) && dayOf(new Date(t.deadline)) <= today).length;
    const calls = leads.filter((l) => l.call_only || (!l.email && !!l.phone)).length;
    const drafts = leads.filter((l) => l.stage === "drafted" && !!l.draft_body).length;
    // The newest snapshot of each source.
    const newest = new Map<string, Widget>();
    for (const s of snaps) if (!newest.has(s.source)) newest.set(s.source, s.data);
    const words = briefWords(due, calls, drafts, [...newest.values()], overnightOf(runs, notes, from));
    const dry = new URL(req.url).searchParams.get("dry") === "1";
    const sent = dry ? 0 : await pushToPhones({ ...words, url: "/app?go=updates", tag: "morning-brief" });
    return Response.json({ ...words, sent });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "The brief could not be put together." }, { status: 500 });
  }
}
