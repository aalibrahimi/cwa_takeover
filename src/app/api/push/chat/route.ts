/**
 * POST /api/push/chat
 *
 * The older address for chat messages. /api/push/event does the same and more; this one is kept so a webhook
 * that already points here keeps working.
 *
 * Pushes a new chat message to phones. Supabase calls this when a row is added to cwa_chat (the General
 * channel) or cwa_dm_chat (direct messages), through a Database Webhook you set up once in the Supabase
 * dashboard (Database > Webhooks: table, event INSERT, this address, and the header below).
 *
 * Auth: the header `x-push-secret` must equal PUSH_WEBHOOK_SECRET. Anything else gets 401.
 *
 * Who is told: for General, everyone with notifications on except the sender. For a direct message, the
 * people in that conversation (dm_groups.subscribers) except the sender.
 *
 * The push carries the sender's name and the start of the message. Images and reply markers are left out.
 *
 * Body (as Supabase sends it): { "type": "INSERT", "table": "cwa_dm_chat", "record": { sent_by, message, dm_group } }
 * Response: 200 { "sent": 2 }
 */

import { timingSafeEqual } from "node:crypto";
import { handleTableEvent, type TableEvent } from "../../../../lib/pushEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Whether the request carries the webhook secret.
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
  if (body.table !== "cwa_chat" && body.table !== "cwa_dm_chat") return Response.json({ sent: 0 });
  return Response.json({ sent: await handleTableEvent(body) });
}
