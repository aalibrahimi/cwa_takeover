/**
 * The phone's money rules: which invoices are still owed and what came in this month. The Dashboard and the
 * Money page both read these, so a figure shown on one is the same figure on the other.
 */

import { amount, madeAt, type Client, type Invoice } from "./data";

/**
 * A date's month in the phone's own time, as "2026-12".
 * @param d The date.
 */
const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
/**
 * A month's name, "December".
 * @param d Any moment in the month.
 */
const monthName = (d: Date) => d.toLocaleDateString("en-US", { month: "long" });
/**
 * Dollars with no cents, "$1,625".
 * @param dollars The amount.
 */
const dollars = (dollars: number) => `$${Math.round(dollars).toLocaleString("en-US")}`;
/**
 * A count with its noun, "1 invoice" or "3 invoices".
 * @param n How many.
 */
const invoicesWord = (n: number) => `${n} ${n === 1 ? "invoice" : "invoices"}`;
/**
 * The sum of what a list of invoices is for, in dollars.
 * @param list The invoices.
 */
export const totalOf = (list: Invoice[]) => list.reduce((a, i) => a + amount(i), 0);
/**
 * When an invoice was paid, or null when it is unpaid or carries no date.
 * @param i The invoice.
 */
export const paidAt = (i: Invoice): Date | null => {
  if (i.status !== "paid" || !i.paid_at) return null;
  const d = new Date(i.paid_at);
  return Number.isNaN(d.getTime()) ? null : d;
};
/**
 * How many whole days lie between a moment and now, never less than none.
 * @param at The earlier moment.
 * @param now The moment to count to.
 */
export const daysBetween = (at: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - at.getTime()) / 86_400_000));

/**
 * The invoices still owed, the oldest first. Only an invoice raised to a client counts: the old ones with no
 * client behind them were tests.
 * @param invoices Every invoice.
 */
export const unpaidInvoices = (invoices: Invoice[]): Invoice[] => invoices.filter((i) => i.status !== "paid" && i.client_account_id).sort((a, b) => (madeAt(a)?.getTime() ?? 0) - (madeAt(b)?.getTime() ?? 0));

/**
 * Who an invoice is to, as a person reads it: the client's own name ("Revora") when the invoice is tied to a
 * client, or the name written on an older invoice, or "a client".
 * @param i The invoice.
 * @param clients Every client.
 */
export const payerOf = (i: Invoice, clients: Pick<Client, "id" | "name">[]): string => clients.find((c) => c.id === i.client_account_id)?.name?.trim() || i.client_name?.trim() || "a client";

/**
 * What is owed, said in one sentence.
 * @param unpaid The invoices still owed, the oldest first.
 * @param clients Every client, for the name of the one the oldest invoice went to.
 * @param now The moment to count days to.
 */
export function owedLine(unpaid: Invoice[], clients: Pick<Client, "id" | "name">[] = [], now: Date = new Date()): string {
  if (unpaid.length === 0) return "Every invoice is paid.";
  const oldest = unpaid[0];
  const made = madeAt(oldest);
  const who = payerOf(oldest, clients);
  if (!made) return unpaid.length === 1 ? `1 invoice, to ${who}.` : `${unpaid.length} invoices. The oldest went to ${who}.`;
  const days = daysBetween(made, now);
  const ago = days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return unpaid.length === 1 ? `1 invoice, sent to ${who} ${ago}.` : `${unpaid.length} invoices. The oldest went to ${who} ${ago}.`;
}

export interface CameIn {
  /** This month's name, "December". */
  monthName: string;
  /** Last month's name, "November". */
  lastName: string;
  /** Invoices paid this month, the latest first. */
  rows: Invoice[];
  /** What they came to, in dollars. */
  total: number;
  /** Invoices paid last month, the latest first. */
  lastRows: Invoice[];
  /** What those came to, in dollars. */
  lastTotal: number;
  /** Every paid invoice, with or without a date. */
  allCount: number;
  /** What every paid invoice came to, in dollars. */
  allTotal: number;
}

/**
 * What came in from invoices this month and last. A month is counted in the phone's own time, and an invoice
 * belongs to the month it was paid in, not the month it was sent.
 * @param invoices Every invoice.
 * @param now The moment that decides which month is this one.
 */
export function cameIn(invoices: Invoice[], now: Date = new Date()): CameIn {
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const dated = invoices.map((i) => ({ i, at: paidAt(i) })).filter((x): x is { i: Invoice; at: Date } => x.at !== null).sort((a, b) => b.at.getTime() - a.at.getTime());
  const rows = dated.filter((x) => monthOf(x.at) === monthOf(now)).map((x) => x.i);
  const lastRows = dated.filter((x) => monthOf(x.at) === monthOf(lastMonth)).map((x) => x.i);
  const all = invoices.filter((i) => i.status === "paid");
  return { monthName: monthName(now), lastName: monthName(lastMonth), rows, total: totalOf(rows), lastRows, lastTotal: totalOf(lastRows), allCount: all.length, allTotal: totalOf(all) };
}

/**
 * What came in this month, said in one sentence, with last month beside it when it brought anything.
 * @param c The month's sums.
 */
export function cameInLine(c: CameIn): string {
  const last = c.lastRows.length ? ` ${c.lastName} brought ${dollars(c.lastTotal)} from ${invoicesWord(c.lastRows.length)}.` : "";
  if (c.rows.length === 0) return `No invoice has been paid in ${c.monthName} yet.${last}`;
  return `From ${invoicesWord(c.rows.length)} paid in ${c.monthName}.${last}`;
}
