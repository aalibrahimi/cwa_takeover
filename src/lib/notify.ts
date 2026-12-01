/**
 * One list of things worth knowing about, kept in the `notifications` table (migrations/clients_hub_09.sql in
 * the desktop repo): an invoice sent, paid, reminded or failed, and the Friday summary. The desktop app, and
 * later the phone app and its push notifications, read from it. Only this site writes to it.
 */

import { db } from "../app/api/stripe/shared";

export type NotificationKind = "invoice_sent" | "invoice_paid" | "invoice_reminded" | "billing_failed" | "weekly_summary";

export interface NotificationInput {
  kind: NotificationKind;
  /** One line: what happened. */
  title: string;
  /** A second line with the detail. Optional. */
  body?: string;
  clientId?: string | null;
  invoiceId?: number | null;
}

/**
 * Records a notification. Never throws: a notification is the smaller thing, and the table may not exist yet.
 * @param n What happened.
 */
export async function notify(n: NotificationInput): Promise<void> {
  try {
    await db("POST", "notifications", { kind: n.kind, title: n.title.slice(0, 200), body: n.body?.slice(0, 1000) ?? null, client_id: n.clientId ?? null, invoice_id: n.invoiceId ?? null });
  } catch (e) {
    console.error("[notify] could not record", n.kind, e);
  }
}
