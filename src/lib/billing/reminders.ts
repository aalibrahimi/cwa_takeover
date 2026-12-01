/**
 * Reminders for unpaid invoices: the daily job that chases so nobody has to.
 *
 * An invoice is reminded when all of this is true:
 *   · it is still pending
 *   · it is linked to a client (client_account_id) whose "Remind about unpaid invoices" is switched on
 *   · it has had no reminder and is at least 7 days old, or has had one and is at least 14 days old
 *   · it is no more than 60 days old (older than that is a conversation, not a reminder)
 * It gets two reminders at most. The second says it is the last. After that the founders are told, once,
 * and the job leaves it alone.
 *
 * The moment Stripe reports a payment the invoice is no longer pending, so it drops out on its own. Invoices
 * that are not linked to a client are never touched, which keeps old and test invoices out of this.
 *
 * The wording is fixed in emails/invoice-reminder.tsx. No model writes anything here.
 */

import { render } from "@react-email/render";
import InvoiceReminderEmail from "../../../emails/invoice-reminder";
import { getResend } from "../../app/api/email/signedRequest";
import { ensurePaymentLink } from "../../app/api/stripe/paymentLink";
import { amountCents, db } from "../../app/api/stripe/shared";
import { notify } from "../notify";
import { founderEmails, showMoney } from "./run";

const FROM = "CodeWithAli <mailer@codewithali.com>";
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const DAY = 86_400_000;
/** Days after an invoice is sent that the first and the second reminder go out. */
export const FIRST_AFTER_DAYS = 7;
export const SECOND_AFTER_DAYS = 14;
/** An invoice older than this is not reminded automatically. */
export const STALE_AFTER_DAYS = 60;
/** The most reminders sent in one run. */
export const MAX_REMINDERS_PER_RUN = 20;

interface PendingInvoice {
  invoice_id: number;
  invoice_title: string | null;
  client_name: string | null;
  client_email: string | null;
  client_account_id: string | null;
  subtotal: number | string | null;
  outcome: number | string | null;
  creation_date: number | string;
  reminder_count: number | null;
  payment_link_url: string | null;
}

export interface ReminderOutcome {
  invoiceId: number;
  client: string;
  status: "reminded" | "last_reminder" | "failed" | "would_remind";
  detail?: string;
}

/**
 * Which reminder an invoice is due, if any.
 * @param ageDays How many days ago it was sent.
 * @param sent How many reminders it has had.
 * @returns 1 or 2 for the reminder that is due now, or 0 for none.
 */
export function reminderDue(ageDays: number, sent: number): 0 | 1 | 2 {
  if (ageDays > STALE_AFTER_DAYS) return 0;
  if (sent <= 0 && ageDays >= FIRST_AFTER_DAYS) return 1;
  if (sent === 1 && ageDays >= SECOND_AFTER_DAYS) return 2;
  return 0;
}

/**
 * Sends the reminders that are due.
 * @param options dry: work out what would be sent and change nothing. now: the moment of the run.
 * @returns What happened for each invoice that was due.
 */
export async function runInvoiceReminders(options: { dry: boolean; now: Date }): Promise<{ dry: boolean; results: ReminderOutcome[] }> {
  const clients = await db<{ id: string; name: string }>("GET", "client_accounts?auto_reminders=is.true&select=id,name");
  if (!clients.length) return { dry: options.dry, results: [] };
  const nameOf = new Map(clients.map((c) => [c.id, c.name]));
  const ids = clients.map((c) => c.id).join(",");
  const invoices = await db<PendingInvoice>("GET", `invoices?status=eq.pending&client_account_id=in.(${ids})&select=invoice_id,invoice_title,client_name,client_email,client_account_id,subtotal,outcome,creation_date,reminder_count,payment_link_url&order=creation_date.asc`);

  const results: ReminderOutcome[] = [];
  for (const inv of invoices) {
    if (results.length >= MAX_REMINDERS_PER_RUN) break;
    const ageDays = Math.floor((options.now.getTime() - Number(inv.creation_date)) / DAY);
    const which = reminderDue(ageDays, inv.reminder_count ?? 0);
    if (!which) continue;
    const client = nameOf.get(inv.client_account_id ?? "") ?? "Client";
    const to = inv.client_email?.trim() ?? "";
    const base = { invoiceId: inv.invoice_id, client };
    if (!EMAIL.test(to)) {
      results.push({ ...base, status: "failed", detail: "The invoice has no valid email address on it." });
      continue;
    }
    if (options.dry) {
      results.push({ ...base, status: "would_remind", detail: `Reminder ${which} of 2 to ${to}, ${ageDays} days after it was sent.` });
      continue;
    }

    try {
      // A link the client can pay at. An invoice raised by hand may not have one yet; without one the reminder still goes.
      let payUrl = inv.payment_link_url ?? undefined;
      if (!payUrl) {
        const link = await ensurePaymentLink(inv.invoice_id);
        if (link.ok) payUrl = link.url;
      }
      const amount = showMoney(amountCents(inv));
      const clientName = inv.client_name?.replace(/[\r\n]+/g, " ").trim() || client;
      const invoiceTitle = inv.invoice_title?.replace(/[\r\n]+/g, " ").trim() || undefined;
      const sentOn = new Date(Number(inv.creation_date)).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
      const last = which === 2;
      const text = [
        `Dear ${clientName},`,
        "",
        last ? `This is a second note about invoice #${inv.invoice_id}, which is still showing as unpaid. If something about it needs changing, tell us and we will sort it out.` : `A quick reminder that invoice #${inv.invoice_id} is still showing as unpaid. If it has already been taken care of, thank you, and please ignore this note.`,
        "",
        `Invoice: #${inv.invoice_id}`,
        ...(invoiceTitle ? [`For: ${invoiceTitle}`] : []),
        `Amount: ${amount}`,
        `Sent on: ${sentOn}`,
        ...(payUrl ? ["", `Pay online: ${payUrl}`] : []),
        "",
        "Questions about this invoice? Reach us at unfold@codewithali.com or +1 (408) 690 4009.",
      ].join("\n");
      let html = "";
      try {
        html = await render(InvoiceReminderEmail({ clientName, invoiceId: String(inv.invoice_id), invoiceTitle, amount, sentOn, payUrl, last }));
      } catch (e) {
        console.error("[reminders] react-email render failed:", e);
      }

      // Count it first, and only for an invoice that has not been counted in the meantime: two runs at once then send one email, not two.
      const claimed = await db("PATCH", `invoices?invoice_id=eq.${inv.invoice_id}&status=eq.pending&reminder_count=eq.${inv.reminder_count ?? 0}`, { reminder_count: which, last_reminder_at: options.now.toISOString() });
      if (!claimed.length) continue;

      const { data, error } = await getResend().emails.send({ from: FROM, to: [to], subject: `${last ? "Second reminder" : "Reminder"}: invoice #${inv.invoice_id} from CodeWithAli`, html: html || undefined, text });
      if (error || !data?.id) {
        // Not sent: take the count back so tomorrow's run tries again.
        await db("PATCH", `invoices?invoice_id=eq.${inv.invoice_id}`, { reminder_count: inv.reminder_count ?? 0 }).catch(() => undefined);
        results.push({ ...base, status: "failed", detail: `The email was refused (${error?.message ?? "no message id"}).` });
        continue;
      }

      await db("POST", "client_activity", { client_id: inv.client_account_id, type: "email", title: `${last ? "Second reminder" : "Reminder"} sent for invoice #${inv.invoice_id}, ${amount}`, body: `Sent automatically to ${to}, ${ageDays} days after the invoice.`, actor_name: "Automatic reminders", metadata: { invoice_id: inv.invoice_id, automatic: true } }).catch((e) => console.error("[reminders] could not add to the timeline", e));
      await notify({ kind: "invoice_reminded", title: `${client}: ${last ? "second and last reminder" : "reminder"} sent for invoice #${inv.invoice_id}`, body: `${amount}, ${ageDays} days old.${last ? " No more will be sent. This one needs you." : ""}`, clientId: inv.client_account_id, invoiceId: inv.invoice_id });
      results.push({ ...base, status: last ? "last_reminder" : "reminded" });
    } catch (e) {
      console.error("[reminders] failed for invoice", inv.invoice_id, e);
      results.push({ ...base, status: "failed", detail: e instanceof Error ? e.message : String(e) });
    }
  }

  // Anything that had its last reminder, or could not be sent, is the founders' to pick up: tell them once.
  const theirs = results.filter((r) => r.status === "last_reminder" || r.status === "failed");
  if (!options.dry && theirs.length) {
    const to = await founderEmails();
    if (to.length) {
      const text = ["Unpaid invoices that now need a person:", "", ...theirs.map((r) => `${r.client}, invoice #${r.invoiceId}: ${r.status === "failed" ? `the reminder could not be sent. ${r.detail ?? ""}` : "the second and last automatic reminder went out today. No more will be sent."}`), "", "Open the client in Takeover to follow up."].join("\n");
      await getResend().emails.send({ from: FROM, to, subject: `Unpaid invoices need you: ${theirs.map((r) => `#${r.invoiceId}`).join(", ")}`.slice(0, 200), text }).catch((e) => console.error("[reminders] could not tell the founders", e));
    }
  }
  return { dry: options.dry, results };
}
