/**
 * POST /api/push/chat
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
import { pushToPhones } from "../../../../lib/push";
import { db } from "../../stripe/shared";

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
  let body: { type?: string; table?: string; record?: { sent_by?: string; message?: string; dm_group?: string | null } };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Body is not valid JSON." }, { status: 400 });
  }
  const record = body.record;
  if (body.type !== "INSERT" || !record?.sent_by || (body.table !== "cwa_chat" && body.table !== "cwa_dm_chat")) return Response.json({ sent: 0 });

  // The words of the message only: no reply marker, no image addresses.
  const words = (record.message ?? "").replace(/\{reply:[^}]*\}/g, "").split("\n").filter((l) => !/^https?:\/\/\S+$/.test(l.trim())).join(" ").replace(/\s+/g, " ").trim();
  const text = words ? (words.length > 140 ? `${words.slice(0, 137)}...` : words) : "Sent an attachment";

  let only: string[] | undefined;
  let where = "General";
  if (body.table === "cwa_dm_chat") {
    const group = record.dm_group ?? "";
    where = group;
    const [row] = await db<{ subscribers: string[] | null }>("GET", `dm_groups?name=eq.${encodeURIComponent(group)}&select=subscribers&limit=1`).catch(() => []);
    only = row?.subscribers ?? [];
    if (!only.length) return Response.json({ sent: 0 });
  }
  const sent = await pushToPhones({ title: body.table === "cwa_chat" ? `${record.sent_by} in General` : record.sent_by, body: text, url: `/app?chat=${encodeURIComponent(where)}`, tag: `chat-${where}` }, record.sent_by, only);
  return Response.json({ sent });
}
