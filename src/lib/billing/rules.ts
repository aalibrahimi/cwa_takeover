// The rules of automatic weekly billing, as pure functions. This is a copy of
// src/app/clients/billing.ts in the Takeover desktop app, which uses the same rules to show what the next
// run will bill. Change one and change the other.

/** The job runs on Fridays at 23:00 UTC: 3 PM Pacific in winter, 4 PM in summer. */
export const BILLING_WEEKDAY = 5;
export const BILLING_HOUR_UTC = 23;

/** What a client needs before it can be billed without anyone looking. */
export interface Billable {
  auto_billing?: boolean | null;
  status: string;
  contact_email: string | null;
  hourly_rate_cents: number | null;
}

/** One logged entry, as far as billing cares. */
export interface BillableEntry {
  id: string;
  date: string;
  duration_minutes: number;
  description: string;
  is_billable: boolean;
  invoice_id: number | null;
}

/**
 * Why a client cannot be billed automatically, in plain words. Empty when it can.
 * @param client The client.
 */
export function billingBlockers(client: Billable): string[] {
  const out: string[] = [];
  if (!client.contact_email?.trim()) out.push("No contact email to send the invoice to");
  if (!client.hourly_rate_cents || client.hourly_rate_cents <= 0) out.push("No hourly rate to price the hours");
  if (client.status !== "active") out.push("The client is not marked Active");
  return out;
}

/**
 * The next time the job runs.
 * @param now The moment to count from.
 * @returns The coming Friday at 23:00 UTC; today's, if it is Friday and that hour has not passed.
 */
export function nextBillingRun(now: Date): Date {
  const run = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), BILLING_HOUR_UTC));
  let ahead = (BILLING_WEEKDAY - run.getUTCDay() + 7) % 7;
  if (ahead === 0 && now.getTime() >= run.getTime()) ahead = 7;
  run.setUTCDate(run.getUTCDate() + ahead);
  return run;
}

/** What one run would put on the invoice. */
export interface BillingDraft {
  entryIds: string[];
  minutes: number;
  /** Hours as billed: minutes over 60, to two decimals. */
  hours: number;
  amountCents: number;
  /** First and last day of the work, YYYY-MM-DD, or null when there is nothing. */
  from: string | null;
  to: string | null;
}

/**
 * Gathers what a run would bill: every billable entry that is not on an invoice yet, up to and including a day.
 * Hours are rounded to two decimals once, on the total, the same way "Invoice these hours" does it by hand.
 * @param entries The client's logged entries.
 * @param rateCents The client's hourly rate in cents.
 * @param through The last day to include, YYYY-MM-DD.
 */
export function billingDraft(entries: BillableEntry[], rateCents: number, through: string): BillingDraft {
  const due = entries.filter((e) => e.is_billable && e.invoice_id === null && e.duration_minutes > 0 && e.date <= through).sort((a, b) => a.date.localeCompare(b.date));
  const minutes = due.reduce((sum, e) => sum + e.duration_minutes, 0);
  const hours = Math.round((minutes / 60) * 100) / 100;
  return {
    entryIds: due.map((e) => e.id),
    minutes,
    hours,
    amountCents: Math.round(hours * rateCents),
    from: due[0]?.date ?? null,
    to: due[due.length - 1]?.date ?? null,
  };
}
