/**
 * POST /api/push/event
 *
 * The database tells the site that something was written: a chat message, a task, a client, an invoice. The
 * site works out who should hear about it and pushes it to their phones (src/lib/pushEvents.ts has the rules).
 *
 * The database calls this itself, from triggers set up by migrations/phone_03_events.sql in the desktop repo.
 *
 * Auth: the header `x-push-secret` must equal PUSH_WEBHOOK_SECRET. Anything else gets 401.
 *
 * Body:     { "type": "INSERT" | "UPDATE", "table": "cwa_todos", "record": { ... }, "old_record": { ... } | null }
 * Response: 200 { "sent": 2 }   how many phones were told
 */

import { timingSafeEqual } from "node:crypto";
import { handleTableEvent, type TableEvent } from "../../../../lib/pushEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Whether the request carries the shared secret.
 * @param req The request.
 */
function authorized(req: Request): boolean {
  const expected = process.env.PUSH_WEBHOOK_SECRET;
  const got = req.headers.get("x-push-secret") ?? "";
  if (!expected || expected.length < 16 || got.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
  } catch {
    return false;
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  let body: TableEvent;
  try {
    body = (await req.json()) as TableEvent;
  } catch {
    return Response.json({ error: "Body is not valid JSON." }, { status: 400 });
  }
  try {
    return Response.json({ sent: await handleTableEvent(body) });
  } catch (e) {
    console.error("[push event] failed", body.table, e);
    return Response.json({ sent: 0 });
  }
}
