// The rules of automatic weekly billing, as pure functions. This is a copy of
// src/app/clients/billing.ts in the Takeover desktop app, which uses the same rules to show what the next
// run will bill. Change one and change the other.

/**
 * The job runs on Fridays at 3 PM Pacific, all year. Cron is in UTC and does not follow daylight saving, so
 * it is started at both 22:00 and 23:00 UTC and only the one that lands on 3 PM Pacific does the work.
 */
export const BILLING_WEEKDAY = 5;
export const BILLING_HOUR_PACIFIC = 15;

/**
 * A moment as the clock in Los Angeles shows it.
 * @param at The moment.
 */
export function pacificClock(at: Date): { year: number; month: number; day: number; hour: number; weekday: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23", weekday: "short" }).formatToParts(at).map((p) => [p.type, p.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour) % 24, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday) };
}

/**
 * Whether a moment is in the hour the job runs: a Friday, 3 PM to 4 PM Pacific.
 * @param at The moment.
 */
export function isBillingHour(at: Date): boolean {
  const clock = pacificClock(at);
  return clock.weekday === BILLING_WEEKDAY && clock.hour === BILLING_HOUR_PACIFIC;
}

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
 * @returns The coming Friday at 3 PM Pacific; today's, if it is Friday and that hour has not come.
 */
export function nextBillingRun(now: Date): Date {
  const clock = pacificClock(now);
  let ahead = (BILLING_WEEKDAY - clock.weekday + 7) % 7;
  if (ahead === 0 && clock.hour >= BILLING_HOUR_PACIFIC) ahead = 7;
  // That Friday's date, then the UTC moment that is 3 PM there: 22:00 UTC in summer, 23:00 in winter.
  const day = new Date(Date.UTC(clock.year, clock.month - 1, clock.day + ahead));
  for (const utcHour of [BILLING_HOUR_PACIFIC + 7, BILLING_HOUR_PACIFIC + 8]) {
    const run = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), utcHour));
    if (pacificClock(run).hour === BILLING_HOUR_PACIFIC) return run;
  }
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), BILLING_HOUR_PACIFIC + 8));
}

/** How often a client is billed. The job runs every Friday; this decides which Fridays count for a client. */
export type Cadence = "weekly" | "biweekly" | "monthly";
export const CADENCES: Cadence[] = ["weekly", "biweekly", "monthly"];

/**
 * A cadence from whatever the database holds. Anything unknown, or no value, is weekly.
 * @param value The stored value.
 */
export function asCadence(value: unknown): Cadence {
  return value === "biweekly" || value === "monthly" ? value : "weekly";
}

/**
 * Whether a client is billed on a given Friday.
 *   weekly     every Friday
 *   biweekly   a Friday at least 14 days after the last one that was handled (so every other Friday)
 *   monthly    the last Friday of the month
 * @param cadence How often the client is billed.
 * @param friday The day of the run, YYYY-MM-DD.
 * @param lastHandled The day of the client's last run that sent an invoice or found nothing to bill, or null if there is none.
 */
export function isBillingDue(cadence: Cadence, friday: string, lastHandled: string | null): boolean {
  if (cadence === "weekly") return true;
  const day = new Date(`${friday}T12:00:00Z`);
  if (cadence === "monthly") {
    const next = new Date(day.getTime() + 7 * 86_400_000);
    return next.getUTCMonth() !== day.getUTCMonth();
  }
  if (!lastHandled) return true;
  return Math.round((day.getTime() - new Date(`${lastHandled}T12:00:00Z`).getTime()) / 86_400_000) >= 14;
}

/**
 * The next time a client is actually billed, given how often.
 * @param now The moment to count from.
 * @param cadence How often the client is billed.
 * @param lastHandled The day of the client's last handled run, or null.
 */
export function nextBillingRunFor(now: Date, cadence: Cadence, lastHandled: string | null): Date {
  let run = nextBillingRun(now);
  // Six Fridays ahead always contains a due one, whatever the cadence.
  for (let i = 0; i < 6 && !isBillingDue(cadence, run.toISOString().slice(0, 10), lastHandled); i++) run = new Date(run.getTime() + 7 * 86_400_000);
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
