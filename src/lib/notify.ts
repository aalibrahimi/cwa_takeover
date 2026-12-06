/**
 * One list of things worth knowing about, kept in the `notifications` table (migrations/clients_hub_09.sql in
 * the desktop repo): an invoice sent, paid, reminded or failed, the Friday summary, a task assigned and a
 * client added. The desktop app, and
 * later the phone app and its push notifications, read from it. Only this site writes to it.
 */

import { db } from "../app/api/stripe/shared";
import { pushToPhones } from "./push";

export type NotificationKind = "invoice_sent" | "invoice_created" | "invoice_paid" | "invoice_reminded" | "billing_failed" | "weekly_summary" | "task_assigned" | "client_added" | "lead_new";

export interface NotificationInput {
  kind: NotificationKind;
  /** One line: what happened. */
  title: string;
  /** A second line with the detail. Optional. */
  body?: string;
  clientId?: string | null;
  invoiceId?: number | null;
  /** Push to these people's phones only. Everyone with notifications on when left out. */
  only?: string[];
  /** Leave this person's phones out: whoever did the thing does not need telling. */
  except?: string;
  /** Where a tap on the push opens the app. The dashboard when left out. */
  url?: string;
  /** Groups pushes on the phone: a newer one with the same tag replaces the older. */
  tag?: string;
}

/**
 * Whether the same thing was already recorded in the last ten minutes. An invoice can be marked paid by Stripe
 * and seen again by the database's own trigger: it should be said once.
 * @param kind The kind of notification.
 * @param invoiceId The invoice it is about.
 */
async function alreadyTold(kind: NotificationKind, invoiceId: number): Promise<boolean> {
  try {
    const since = new Date(Date.now() - 10 * 60_000).toISOString();
    const rows = await db("GET", `notifications?kind=eq.${kind}&invoice_id=eq.${invoiceId}&created_at=gte.${encodeURIComponent(since)}&select=id&limit=1`);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Records a notification and pushes it to phones. Never throws: a notification is the smaller thing, and the table may not exist yet.
 * @param n What happened.
 * @returns How many phones were told. Zero when it was already said.
 */
export async function notify(n: NotificationInput): Promise<number> {
  if (n.kind === "invoice_paid" && n.invoiceId && (await alreadyTold(n.kind, n.invoiceId))) return 0;
  try {
    await db("POST", "notifications", { kind: n.kind, title: n.title.slice(0, 200), body: n.body?.slice(0, 1000) ?? null, client_id: n.clientId ?? null, invoice_id: n.invoiceId ?? null });
  } catch (e) {
    console.error("[notify] could not record", n.kind, e);
  }
  // The same news to phones. A push that cannot be sent is logged and forgotten.
  return pushToPhones({ title: n.title.slice(0, 120), body: n.body?.slice(0, 180), url: n.url ?? "/app", tag: n.tag ?? (n.invoiceId ? `invoice-${n.invoiceId}` : n.kind) }, n.except, n.only);
}
