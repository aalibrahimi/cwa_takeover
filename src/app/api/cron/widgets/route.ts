/**
 * GET /api/cron/widgets
 *
 * Vercel Cron target, every fifteen minutes (see vercel.json). Runs every adapter in src/lib/widgets, saves
 * each answer in `widget_snapshots`, and removes snapshots over thirty days old. Home reads the table, so it
 * opens at once and still shows the last good answer when a source is down.
 *
 * It only reads from the sources. An adapter that fails is saved as a widget that says so; it never stops the others.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends.
 * Responses: 200 { saved: [{ source, status }] }, 401 without the secret, 500 when the database refuses.
 * Needs in the database: migrations/widgets_01_snapshots.sql (in the desktop repo).
 * Env: CRON_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE, and what each adapter needs.
 */

import { timingSafeEqual } from "node:crypto";
import { cronAuthorized } from "../../../../lib/outreach";
import { recordJob } from "../../../../lib/jobRuns";
import { ADAPTERS } from "../../../../lib/widgets";
import { unread } from "../../../../lib/widgets/types";
import { db } from "../../stripe/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request): Promise<Response> {
  if (!cronAuthorized(req, timingSafeEqual)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const names = Object.keys(ADAPTERS);
    const got = await Promise.all(names.map((n) => ADAPTERS[n]().catch((e: unknown) => unread(n, e instanceof Error ? e.message : "It failed."))));
    const saved: { source: string; status: string }[] = [];
    for (const [i, source] of names.entries()) {
      await db("POST", "widget_snapshots", { source, ok: got[i].status !== "bad", data: got[i] as unknown as Record<string, unknown> });
      saved.push({ source, status: got[i].status });
    }
    await db("DELETE", `widget_snapshots?taken_at=lt.${encodeURIComponent(new Date(Date.now() - 30 * 86_400_000).toISOString())}`);
    const bad = saved.filter((s) => s.status === "bad");
    await recordJob("widgets", bad.length === 0, bad.length ? `${bad.map((b) => b.source).join(", ")} did not answer` : `${saved.length} sources read`);
    return Response.json({ saved });
  } catch (e) {
    await recordJob("widgets", false, e instanceof Error ? e.message : "The run failed.");
    return Response.json({ error: e instanceof Error ? e.message : "The run failed." }, { status: 500 });
  }
}
