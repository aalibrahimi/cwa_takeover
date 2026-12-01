/**
 * The Friday summary: one email to the founders after the weekly billing run, so the week can be read in a
 * minute without opening the app. It says what was billed in this run, what clients paid in the last seven
 * days, what is still owed, and who logged the hours.
 *
 * "Still owed" counts only invoices linked to a client, so old unlinked and test invoices do not inflate it.
 * Every figure is read from the database at the moment of the run; nothing is estimated.
 */

import { render } from "@react-email/render";
import WeeklySummaryEmail from "../../../emails/weekly-summary";
import { getResend } from "../../app/api/email/signedRequest";
import { amountCents, db } from "../../app/api/stripe/shared";
import { notify } from "../notify";
import { founderEmails, showDay, showMoney, showTime, type ClientOutcome } from "./run";

const FROM = "CodeWithAli <mailer@codewithali.com>";

type Amounts = { subtotal: number | string | null; outcome: number | string | null };

/** The figures in a summary, worked out from rows already read. Split out so it can be tested without a database. */
export interface SummaryFigures {
  billedCents: number;
  sent: ClientOutcome[];
  paidCents: number;
  paidCount: number;
  owedCents: number;
  owedCount: number;
  /** Minutes logged against clients this week, per person, most first. */
  byPerson: { name: string; minutes: number }[];
  totalMinutes: number;
  attention: string[];
}

/**
 * Works the summary's figures out.
 * @param results What the billing run did for each client.
 * @param paid Invoices paid in the last seven days.
 * @param owed Invoices still pending that are linked to a client.
 * @param entries Time logged against clients in the last seven days.
 * @param names Each person's name by their user id.
 */
export function summaryFigures(results: ClientOutcome[], paid: Amounts[], owed: Amounts[], entries: { user_id: string; duration_minutes: number }[], names: Record<string, string>): SummaryFigures {
  const sent = results.filter((r) => r.status === "sent");
  const minutes = new Map<string, number>();
  for (const e of entries) minutes.set(e.user_id, (minutes.get(e.user_id) ?? 0) + e.duration_minutes);
  return {
    billedCents: sent.reduce((a, r) => a + (r.amountCents ?? 0), 0),
    sent,
    paidCents: paid.reduce((a, i) => a + amountCents(i), 0),
    paidCount: paid.length,
    owedCents: owed.reduce((a, i) => a + amountCents(i), 0),
    owedCount: owed.length,
    byPerson: [...minutes].map(([id, m]) => ({ name: names[id] ?? "Someone", minutes: m })).sort((a, b) => b.minutes - a.minutes),
    totalMinutes: [...minutes.values()].reduce((a, m) => a + m, 0),
    attention: results.filter((r) => r.status === "failed" || r.status === "skipped").map((r) => `${r.client}: ${r.detail ?? r.status}`),
  };
}

/**
 * Reads the week's figures and emails the founders the summary. Never throws: the billing has already
 * happened by the time this runs, and a missing summary must not look like a failed run.
 * @param periodEnd The week's last day, YYYY-MM-DD (the day of the run, in Pacific time).
 * @param results What the billing run did for each client.
 * @param now The moment of the run.
 */
export async function sendWeeklySummary(periodEnd: string, results: ClientOutcome[], now: Date): Promise<void> {
  try {
    const to = await founderEmails();
    if (!to.length) return;
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const firstDay = new Date(new Date(`${periodEnd}T12:00:00Z`).getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
    const [paid, owed, entries, people] = await Promise.all([
      db<Amounts>("GET", `invoices?status=eq.paid&paid_at=gte.${encodeURIComponent(weekAgo.toISOString())}&select=subtotal,outcome`).catch(() => [] as Amounts[]),
      db<Amounts>("GET", "invoices?status=eq.pending&client_account_id=not.is.null&select=subtotal,outcome"),
      db<{ user_id: string; duration_minutes: number }>("GET", `time_entries?client_id=not.is.null&date=gte.${firstDay}&date=lte.${periodEnd}&select=user_id,duration_minutes`),
      db<{ supa_id: string | null; username: string | null }>("GET", "employee?select=supa_id,username"),
    ]);
    const names = Object.fromEntries(people.filter((p) => p.supa_id).map((p) => [p.supa_id as string, p.username ?? "Someone"]));
    const f = summaryFigures(results, paid, owed, entries, names);

    const rows: [string, string][] = [
      ["Invoices sent", f.sent.length ? f.sent.map((r) => `${r.client} #${r.invoiceId} (${showMoney(r.amountCents ?? 0)})`).join(", ") : "None this week"],
      ["Paid, last 7 days", f.paidCount ? `${showMoney(f.paidCents)} across ${f.paidCount} ${f.paidCount === 1 ? "invoice" : "invoices"}` : "Nothing paid"],
      ["Still owed", f.owedCount ? `${showMoney(f.owedCents)} across ${f.owedCount} ${f.owedCount === 1 ? "invoice" : "invoices"}` : "Nothing outstanding"],
      ["Hours on clients", f.totalMinutes ? `${showTime(f.totalMinutes)} (${f.byPerson.map((p) => `${p.name} ${showTime(p.minutes)}`).join(", ")})` : "None logged"],
    ];
    const weekEnding = showDay(periodEnd, true);
    const billed = showMoney(f.billedCents);
    const text = [`Week ending ${weekEnding}`, "", `Billed this week: ${billed}`, ...rows.map(([k, v]) => `${k}: ${v}`), "", f.attention.length ? `Needs you:\n${f.attention.map((a) => `  ${a}`).join("\n")}` : "Nothing needs you from this run."].join("\n");
    let html = "";
    try {
      html = await render(WeeklySummaryEmail({ weekEnding, billed, rows, attention: f.attention }));
    } catch (e) {
      console.error("[weekly-summary] react-email render failed:", e);
    }
    const { error } = await getResend().emails.send({ from: FROM, to, subject: `This week: ${billed} billed, ${showMoney(f.paidCents)} paid, ${showMoney(f.owedCents)} owed`, html: html || undefined, text });
    if (error) console.error("[weekly-summary] the email was refused:", error.message);
    await notify({ kind: "weekly_summary", title: `Week ending ${showDay(periodEnd)}: ${billed} billed, ${showMoney(f.paidCents)} paid`, body: `${showMoney(f.owedCents)} still owed. ${showTime(f.totalMinutes)} logged on clients.` });
  } catch (e) {
    console.error("[weekly-summary] could not be sent:", e);
  }
}
