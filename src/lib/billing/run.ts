/**
 * Automatic weekly billing: what the Friday job does for each client that has it switched on.
 *
 * For one client, in order:
 *   1. Stop if this client was already billed for this period (a retried job must not bill twice), or if
 *      this is not one of its Fridays (a client can be billed weekly, every two weeks, or monthly).
 *   2. Stop, and say why, if the client has no contact email, no hourly rate, or is not Active.
 *   3. Gather the billable hours that are not on an invoice yet, up to and including the period's last day.
 *      None: record "nothing to bill" and stop. No invoice is raised for zero.
 *   4. Raise the invoice and mark exactly those hours as billed on it.
 *   5. Make the Stripe payment link.
 *   6. Build the PDF and email the client: the invoice, the link, and the work it covers.
 *   7. Put it on the client's timeline and record the run.
 *
 * If none of the hours can be marked in step 4 (something else billed them in the same moment), the new
 * invoice is removed again. If a later step fails, the invoice and its hours stay as they are, nothing further is sent, and the run
 * is recorded as failed with the reason, so a person can finish it from the app. Hours are never billed twice:
 * they are marked the moment the invoice exists.
 *
 * The client is never shown the log. The email and the PDF carry a short written account of the work
 * (src/lib/clientWords.ts): a paragraph or two that Axon writes from the entries' notes, with no commit
 * messages, repository or file names, and no day-by-day list, then the total time worked. Nobody reviews
 * that account before it goes, so it is kept on a short lead: it is told to use only the notes, it is capped
 * in length, anything that still reads like the log is thrown out, and if Axon fails the account is built
 * from the notes a person typed instead.
 *
 * After a run, anything that did not go out (failed or skipped) is emailed to the studio, so a problem is
 * seen the same day and not when someone next opens the app.
 */

import { render } from "@react-email/render";
import InvoiceEmail from "../../../emails/invoice";
import { getResend } from "../../app/api/email/signedRequest";
import { clientAccount } from "../clientWords";
import { notify } from "../notify";
import { MIN_CENTS, ensurePaymentLink } from "../../app/api/stripe/paymentLink";
import { UpstreamError, db } from "../../app/api/stripe/shared";
import { invoicePdf } from "./pdf";
import { asCadence, billingBlockers, billingDraft, isBillingDue, type BillableEntry } from "./rules";

/** The only address invoices are sent from. The same one /api/email/invoice uses. */
const FROM = "CodeWithAli <mailer@codewithali.com>";
/** The most clients billed in one run, so a bad query can never send a flood. */
export const MAX_CLIENTS_PER_RUN = 15;
/** Where the studio hears about a run that did not go out. BILLING_ALERT_TO overrides it. */
const ALERT_TO = "unfold@codewithali.com";

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

interface ClientRow {
  id: string;
  name: string;
  status: string;
  contact_name: string | null;
  contact_email: string | null;
  hourly_rate_cents: number | null;
  company: string | null;
  auto_billing: boolean;
  /** "weekly", "biweekly" or "monthly". Absent until migrations/clients_hub_08.sql is run, which reads as weekly. */
  billing_cadence?: string | null;
}

/** The rank of the CEO and COO in the employee table. The same number the Stripe webhook uses. */
const FOUNDER_RANK = 99;

/**
 * The founders' email addresses, lower-cased and without repeats. They get a blind copy of every invoice the
 * job sends, and they are the only people a test invoice can be sent to.
 * @returns The addresses, or none if the employee table could not be read.
 */
export async function founderEmails(): Promise<string[]> {
  try {
    const rows = await db<{ email: string | null }>("GET", `employee?role_rank=gte.${FOUNDER_RANK}&select=email`);
    return [...new Set(rows.map((r) => r.email?.trim().toLowerCase() ?? "").filter((e) => EMAIL.test(e)))];
  } catch (e) {
    console.error("[weekly-billing] could not read the founders' addresses:", e);
    return [];
  }
}

/** What happened for one client. Only sent, nothing, skipped and failed are recorded; the rest are answers to whoever asked. */
export interface ClientOutcome {
  clientId: string;
  client: string;
  status: "sent" | "nothing" | "skipped" | "failed" | "already" | "not_due" | "would_send" | "test_sent";
  invoiceId?: number;
  minutes?: number;
  amountCents?: number;
  detail?: string;
}

export interface RunOptions {
  /** True to work out what would be billed and change nothing: no invoice, no link, no email, no record. */
  dry: boolean;
  /** Limit the run to one client. */
  onlyClientId?: string;
  /** With onlyClientId: look at that client even when its automatic billing is switched off. For previews from the app. */
  includeOff?: boolean;
  /** Send a test invoice to this address in place of billing: nothing is raised, marked, linked or recorded. Needs onlyClientId. */
  testTo?: string;
  /** Bill now: do not wait for the client's Friday, and bill again on a day already handled. Needs onlyClientId. For a founder asking from the app. */
  force?: boolean;
  /** The moment of the run. The period ends on this day in Pacific time. */
  now: Date;
}

/**
 * The calendar day in Pacific time, as YYYY-MM-DD.
 * @param at The moment.
 */
export function pacificDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/**
 * A day as shown to a client.
 * @param iso YYYY-MM-DD.
 * @param long True for "December 4, 2026", false for "Dec 4".
 */
export function showDay(iso: string, long = false): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", long ? { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" } : { timeZone: "UTC", month: "short", day: "numeric" });
}

/**
 * A length of time as hours and minutes: 283 becomes "4 h 43 min".
 * @param minutes The time in minutes.
 */
export function showTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
}

/**
 * Cents as dollars with two decimals: 16520 becomes "$165.20".
 * @param cents The amount in cents.
 */
export const showMoney = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Writes one row to billing_runs. A failure to write is logged and swallowed: by then the invoice has gone
 * out or not, and the record is the smaller thing.
 * @param outcome What happened.
 * @param periodEnd The period's last day.
 */
async function record(outcome: ClientOutcome, periodEnd: string): Promise<void> {
  try {
    await db("POST", "billing_runs", {
      client_id: outcome.clientId,
      period_end: periodEnd,
      status: outcome.status,
      invoice_id: outcome.invoiceId ?? null,
      minutes: outcome.minutes ?? 0,
      amount_cents: outcome.amountCents ?? 0,
      detail: outcome.detail ?? null,
    });
  } catch (e) {
    console.error("[weekly-billing] could not record the run for", outcome.client, e);
  }
}

/**
 * Bills one client, or says why not.
 * @param client The client's row.
 * @param periodEnd The last day of work to include, YYYY-MM-DD.
 * @param dry True to change nothing.
 * @param copies Addresses that get a blind copy of the invoice email.
 * @param testTo Given, a test invoice is emailed to this address and nothing else happens: no invoice, no hours marked, no link, no record.
 * @param force True to bill whatever is unbilled now, whether or not this is the client's day and whether or not the day was already handled.
 */
export async function billClient(client: ClientRow, periodEnd: string, dry: boolean, copies: string[] = [], testTo?: string, force = false): Promise<ClientOutcome> {
  const base = { clientId: client.id, client: client.name };
  const test = !!testTo;

  // The last run that sent an invoice or found nothing to bill decides two things: whether this period is
  // already done, and, for a client billed every two weeks, whether this Friday counts.
  const [last] = await db<{ period_end: string }>("GET", `billing_runs?client_id=eq.${client.id}&status=in.(sent,nothing)&select=period_end&order=period_end.desc&limit=1`);
  if (!test && !force) {
    if (last?.period_end === periodEnd) return { ...base, status: "already", detail: `Already handled for the period ending ${periodEnd}.` };
    const cadence = asCadence(client.billing_cadence);
    if (!isBillingDue(cadence, periodEnd, last?.period_end ?? null)) {
      return { ...base, status: "not_due", detail: cadence === "monthly" ? "Billed monthly, on the last Friday of the month. Not this one." : "Billed every two weeks. Not this Friday." };
    }
  }

  // A test goes to the person testing, so the client's own address is not needed for it.
  const blockers = billingBlockers(client).filter((b) => !test || !/contact email/i.test(b));
  const to = testTo ?? client.contact_email?.trim() ?? "";
  if (!test && to && !EMAIL.test(to)) blockers.push("The contact email is not one valid address");
  if (blockers.length) {
    const outcome: ClientOutcome = { ...base, status: "skipped", detail: `${blockers.join(". ")}.` };
    if (!dry && !test) await record(outcome, periodEnd);
    return outcome;
  }

  const entries = await db<BillableEntry>("GET", `time_entries?client_id=eq.${client.id}&is_billable=is.true&invoice_id=is.null&date=lte.${periodEnd}&select=id,date,duration_minutes,description,is_billable,invoice_id&order=date.asc`);
  const rateCents = client.hourly_rate_cents ?? 0;
  const draft = billingDraft(entries, rateCents, periodEnd);
  const sums = { minutes: draft.minutes, amountCents: draft.amountCents };

  if (!draft.entryIds.length) {
    const outcome: ClientOutcome = { ...base, status: "nothing" };
    if (!dry && !test) await record(outcome, periodEnd);
    return outcome;
  }
  if (draft.amountCents < MIN_CENTS) {
    const outcome: ClientOutcome = { ...base, ...sums, status: "skipped", detail: "The total is under $0.50, which cannot be charged. The hours stay unbilled for next week." };
    if (!dry && !test) await record(outcome, periodEnd);
    return outcome;
  }
  if (dry) return { ...base, ...sums, status: "would_send", detail: `${draft.entryIds.length} entries, ${showTime(draft.minutes)}, to ${to}.` };

  const range = draft.from === draft.to ? showDay(draft.from!) : `${showDay(draft.from!)} to ${showDay(draft.to!)}`;
  const title = `${client.name}, ${range}`;
  const total = draft.amountCents / 100;
  const line = { name: `Hours, ${range}`, qty: draft.hours, price: rateCents / 100, total };
  const billed = entries.filter((e) => draft.entryIds.includes(e.id)).sort((x, y) => x.date.localeCompare(y.date));
  // What the client reads about the work: a short written account, never the log itself (no commit messages, no day-by-day list).
  const about = (await clientAccount(client.name, billed.map((e) => e.description), "invoice")).paragraphs;
  const amount = showMoney(draft.amountCents);
  const clientName = client.contact_name?.trim() || client.name;
  /**
   * The invoice PDF.
   * @param invoiceId The number printed on it.
   * @param payUrl Where to pay, when there is a link.
   */
  const pdfFor = (invoiceId: number | string, payUrl?: string) =>
    invoicePdf({ invoiceId, date: showDay(periodEnd, true), clientName, clientEmail: client.contact_email?.trim() || undefined, title, lineName: line.name, about, totalTime: showTime(draft.minutes), hours: String(draft.hours), rate: showMoney(rateCents), total: amount, payUrl });

  // ── A test: the same email and PDF, sent to the person testing. Nothing is raised, marked, linked or recorded. ──
  if (test) {
    const intro = `This is a test of the automatic invoice for ${client.name}, for work through ${showDay(periodEnd, true)}. Nothing was billed and the client was not emailed. The real one carries an invoice number and a pay button.`;
    const text = [`Dear ${clientName},`, "", intro, "", "Invoice: #TEST", `For: ${title}`, `Amount: ${amount}`, "", "What this covers:", ...about.flatMap((p) => [p, ""]), `Total time worked: ${showTime(draft.minutes)}`].join("\n");
    let html = "";
    try {
      html = await render(InvoiceEmail({ clientName, invoiceId: "TEST", invoiceTitle: title, amount, intro, about, totalTime: showTime(draft.minutes) }));
    } catch (e) {
      console.error("[weekly-billing] react-email render failed:", e);
    }
    try {
      const { data, error } = await getResend().emails.send({
        from: FROM,
        to: [to],
        subject: `[Test] Invoice for ${client.name}, work through ${showDay(periodEnd)}`,
        html: html || undefined,
        text,
        attachments: [{ filename: "Invoice-TEST.pdf", content: pdfFor("TEST"), contentType: "application/pdf" }],
      });
      if (error || !data?.id) return { ...base, ...sums, status: "failed", detail: `The test email was refused (${error?.message ?? "no message id"}).` };
    } catch (e) {
      return { ...base, ...sums, status: "failed", detail: `The test email could not be sent (${e instanceof Error ? e.message : String(e)}).` };
    }
    return { ...base, ...sums, status: "test_sent", detail: `Sent to ${to}. ${draft.entryIds.length} entries, ${showTime(draft.minutes)}. Nothing was billed.` };
  }

  // ── From here on things change. ──
  const [invoice] = await db<{ invoice_id: number }>("POST", "invoices", {
    invoice_title: title,
    client_name: client.contact_name?.trim() || client.name,
    client_email: to,
    client_location: "",
    item_1: line.name,
    qty_1: line.qty,
    price_1: line.price,
    total_1: line.total,
    line_items: [line],
    note: `Billed automatically for work through ${showDay(periodEnd, true)}.`,
    subtotal: total,
    adjustment: 0,
    discount: 0,
    sender: "CodeWithAli",
    bank_account: "-",
    outcome: total,
    creation_date: Date.now(),
    status: "pending",
    company: client.company ?? "CodeWithAli",
    client_account_id: client.id,
  });
  if (!invoice?.invoice_id) throw new Error("The invoice was not saved: the database returned no row.");
  const invoiceId = Number(invoice.invoice_id);
  const made = { ...base, ...sums, invoiceId };

  /**
   * Records a failure after the invoice exists, and returns it.
   * @param why What went wrong, in words a founder can act on.
   */
  const fail = async (why: string): Promise<ClientOutcome> => {
    const outcome: ClientOutcome = { ...made, status: "failed", detail: `Invoice #${invoiceId} was raised and its hours marked as billed, but ${why} Nothing was emailed. Send it from the app.` };
    await record(outcome, periodEnd);
    await notify({ kind: "billing_failed", title: `${client.name}: the automatic invoice did not send`, body: outcome.detail, clientId: client.id, invoiceId });
    return outcome;
  };

  // Mark the hours at once, so nothing can offer them again. Only entries still unbilled are taken.
  let marked = 0;
  for (let i = 0; i < draft.entryIds.length; i += 80) {
    const ids = draft.entryIds.slice(i, i + 80).join(",");
    marked += (await db("PATCH", `time_entries?id=in.(${ids})&invoice_id=is.null`, { invoice_id: invoiceId })).length;
  }
  if (marked === 0) {
    // Every entry was billed by something else in the moment between reading and marking (a second run, or
    // a person invoicing by hand). This invoice bills nothing, so it is taken back out.
    await db("DELETE", `invoices?invoice_id=eq.${invoiceId}&status=eq.pending`).catch((e) => console.error("[weekly-billing] could not remove the empty invoice", invoiceId, e));
    const outcome: ClientOutcome = { ...base, status: "failed", detail: `These hours were invoiced by something else at the same moment, so the duplicate invoice #${invoiceId} was removed. Nothing was emailed.` };
    await record(outcome, periodEnd);
    return outcome;
  }
  if (marked !== draft.entryIds.length) {
    return fail(`only ${marked} of its ${draft.entryIds.length} entries could be marked, so its total may be wrong. Check it first.`);
  }

  const sent = await deliver({ client, invoiceId, title, amountCents: draft.amountCents, minutes: draft.minutes, hours: String(draft.hours), rateCents, lineName: line.name, range, about, to, periodEnd, copies });
  if (!sent.ok) return fail(sent.why);
  const outcome: ClientOutcome = { ...made, status: "sent" };
  await record(outcome, periodEnd);
  return outcome;
}

/** Everything needed to send an invoice that already exists. */
interface Delivery {
  client: ClientRow;
  invoiceId: number;
  /** The invoice's title: the client and the days it covers. */
  title: string;
  amountCents: number;
  minutes: number;
  /** The hours on the invoice's one line, as printed. */
  hours: string;
  rateCents: number;
  /** The name of the invoice's one line. */
  lineName: string;
  /** The days the work covers, in words: "Nov 24 to Nov 25". */
  range: string;
  /** What the client reads about the work. */
  about: string[];
  /** The client's address. */
  to: string;
  /** The period's last day, YYYY-MM-DD. */
  periodEnd: string;
  /** Addresses that get a blind copy. */
  copies: string[];
}

/**
 * Sends an invoice that already exists: makes its payment link, builds the PDF, emails the client, and puts
 * it on the client's timeline. The Friday job, Bill now and Retry all send through here. It records nothing
 * in billing_runs: the caller does, since only the caller knows whether this was a first try or a retry.
 * @param d The invoice and who it goes to.
 * @returns ok, or why it did not go out, in words that finish the sentence "the invoice was raised, but ...".
 */
async function deliver(d: Delivery): Promise<{ ok: true } | { ok: false; why: string }> {
  const { client, invoiceId, title, about, to, periodEnd } = d;
  const amount = showMoney(d.amountCents);
  const clientName = client.contact_name?.trim() || client.name;
  const link = await ensurePaymentLink(invoiceId);
  if (!link.ok) return { ok: false, why: `the payment link could not be made (${[link.error, link.providerCode].filter(Boolean).join(" ")}).` };

  const pdf = invoicePdf({ invoiceId, date: showDay(periodEnd, true), clientName, clientEmail: client.contact_email?.trim() || undefined, title, lineName: d.lineName, about, totalTime: showTime(d.minutes), hours: d.hours, rate: showMoney(d.rateCents), total: amount, payUrl: link.url });

  const intro = `Here is your invoice for work through ${showDay(periodEnd, true)}. The PDF is attached, and you can pay online with the button below.`;
  const text = [
    `Dear ${clientName},`,
    "",
    intro,
    "",
    `Invoice: #${invoiceId}`,
    `For: ${title}`,
    `Amount: ${amount}`,
    "",
    "What this covers:",
    ...about.flatMap((p) => [p, ""]),
    `Total time worked: ${showTime(d.minutes)}`,
    "",
    `Pay online: ${link.url}`,
    "",
    "Questions about this invoice? Reach us at unfold@codewithali.com or +1 (408) 690 4009.",
    "This email is auto-generated. Please do not reply directly.",
  ].join("\n");
  let html = "";
  try {
    html = await render(InvoiceEmail({ clientName, invoiceId: String(invoiceId), invoiceTitle: title, amount, payUrl: link.url, intro, about, totalTime: showTime(d.minutes) }));
  } catch (e) {
    // The plain-text body still goes out if rendering fails.
    console.error("[weekly-billing] react-email render failed:", e);
  }
  // Blind copies: the founders, plus anyone named in BILLING_COPY_TO. Never the client's own address twice.
  const bcc = [...new Set([...d.copies, ...(process.env.BILLING_COPY_TO ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => EMAIL.test(s))])].filter((s) => s !== to.toLowerCase());
  try {
    const { data, error } = await getResend().emails.send({
      from: FROM,
      to: [to],
      ...(bcc.length ? { bcc } : {}),
      subject: `Invoice #${invoiceId} from CodeWithAli, work through ${showDay(periodEnd)}`,
      html: html || undefined,
      text,
      attachments: [{ filename: `Invoice-${invoiceId}.pdf`, content: pdf, contentType: "application/pdf" }],
    });
    if (error || !data?.id) return { ok: false, why: `the email was refused (${error?.message ?? "no message id"}).` };
  } catch (e) {
    return { ok: false, why: `the email could not be sent (${e instanceof Error ? e.message : String(e)}).` };
  }

  try {
    await db("POST", "client_activity", {
      client_id: client.id,
      type: "invoice",
      title: `Invoice #${invoiceId} sent automatically, ${amount}`,
      body: `${showTime(d.minutes)} of work, ${d.range}, emailed to ${to} with a payment link.`,
      actor_name: "Automatic billing",
      metadata: { invoice_id: invoiceId, automatic: true },
    });
  } catch (e) {
    console.error("[weekly-billing] sent, but could not add it to the timeline for", client.name, e);
  }
  await notify({ kind: "invoice_sent", title: `${client.name}: invoice #${invoiceId} sent, ${amount}`, body: `${showTime(d.minutes)} of work, ${d.range}, emailed to ${to}.`, clientId: client.id, invoiceId });
  return { ok: true };
}

/**
 * Sends the invoice a failed run already raised. The run failed after the invoice was saved and its hours
 * marked, so nothing is raised again: the same invoice goes out, from the hours that are on it.
 * @param clientId The client's id.
 * @returns What happened: sent, failed again, or skipped with the reason there was nothing to retry.
 */
export async function retryClient(clientId: string): Promise<ClientOutcome> {
  const [client] = await db<ClientRow>("GET", `client_accounts?id=eq.${clientId}&select=id,name,status,contact_name,contact_email,hourly_rate_cents,company,auto_billing&limit=1`);
  if (!client) return { clientId, client: "", status: "skipped", detail: "There is no client with that id." };
  const base = { clientId: client.id, client: client.name };
  const [run] = await db<{ invoice_id: number | null; period_end: string }>("GET", `billing_runs?client_id=eq.${client.id}&status=eq.failed&invoice_id=not.is.null&select=invoice_id,period_end&order=ran_at.desc&limit=1`);
  if (!run?.invoice_id) return { ...base, status: "skipped", detail: "No failed run with an invoice to send again." };
  const invoiceId = Number(run.invoice_id);
  const [later] = await db("GET", `billing_runs?client_id=eq.${client.id}&status=eq.sent&invoice_id=eq.${invoiceId}&select=id&limit=1`);
  if (later) return { ...base, invoiceId, status: "already", detail: `Invoice #${invoiceId} has gone out since.` };
  const [invoice] = await db<{ invoice_id: number; invoice_title: string | null; status: string; subtotal: number | null; outcome: number | null; item_1: string | null; qty_1: number | null }>("GET", `invoices?invoice_id=eq.${invoiceId}&select=invoice_id,invoice_title,status,subtotal,outcome,item_1,qty_1&limit=1`);
  if (!invoice) return { ...base, invoiceId, status: "skipped", detail: `Invoice #${invoiceId} is no longer there.` };
  if (invoice.status !== "pending") return { ...base, invoiceId, status: "skipped", detail: `Invoice #${invoiceId} is already ${invoice.status}.` };
  const to = client.contact_email?.trim() ?? "";
  if (!EMAIL.test(to)) return { ...base, invoiceId, status: "skipped", detail: "The client has no valid contact email." };

  const entries = await db<BillableEntry>("GET", `time_entries?invoice_id=eq.${invoiceId}&select=id,date,duration_minutes,description,is_billable,invoice_id&order=date.asc`);
  const minutes = entries.reduce((a, e) => a + Number(e.duration_minutes ?? 0), 0);
  const amountCents = Math.round(Number(invoice.outcome ?? invoice.subtotal ?? 0) * 100);
  const sums = { minutes, amountCents, invoiceId };
  const from = entries[0]?.date;
  const until = entries[entries.length - 1]?.date;
  const range = !from || !until ? showDay(run.period_end) : from === until ? showDay(from) : `${showDay(from)} to ${showDay(until)}`;
  const title = invoice.invoice_title?.trim() || `${client.name}, ${range}`;
  const about = (await clientAccount(client.name, entries.map((e) => e.description), "invoice")).paragraphs;
  const sent = await deliver({ client, invoiceId, title, amountCents, minutes, hours: String(invoice.qty_1 ?? Math.round((minutes / 60) * 100) / 100), rateCents: client.hourly_rate_cents ?? 0, lineName: invoice.item_1?.trim() || `Hours, ${range}`, range, about, to, periodEnd: run.period_end, copies: await founderEmails() });
  if (!sent.ok) {
    const outcome: ClientOutcome = { ...base, ...sums, status: "failed", detail: `Invoice #${invoiceId} was tried again, but ${sent.why} Nothing was emailed.` };
    await record(outcome, run.period_end);
    return outcome;
  }
  const outcome: ClientOutcome = { ...base, ...sums, status: "sent", detail: "Sent on a second try." };
  await record(outcome, run.period_end);
  return outcome;
}

/**
 * Runs weekly billing for every client that has it switched on.
 * @param options Whether to change anything, an optional single client, and the moment of the run.
 * @returns The period's last day and what happened for each client.
 */
export async function runWeeklyBilling(options: RunOptions): Promise<{ periodEnd: string; dry: boolean; results: ClientOutcome[] }> {
  const periodEnd = pacificDay(options.now);
  const one = options.onlyClientId && /^[0-9a-f-]{36}$/i.test(options.onlyClientId) ? options.onlyClientId : undefined;
  const test = one && options.testTo ? options.testTo : undefined;
  // Every client that is switched on; or one named client, switched on or not, for a preview or a test from the app.
  const which = one ? `id=eq.${one}${options.includeOff || test || options.force ? "" : "&auto_billing=is.true"}` : "auto_billing=is.true";
  const columns = "id,name,status,contact_name,contact_email,hourly_rate_cents,company,auto_billing";
  let clients: ClientRow[];
  try {
    clients = await db<ClientRow>("GET", `client_accounts?${which}&select=${columns},billing_cadence&order=name.asc&limit=${MAX_CLIENTS_PER_RUN}`);
  } catch (e) {
    // Before migrations/clients_hub_08.sql there is no cadence column: every client is weekly.
    if (!(e instanceof UpstreamError) || !/billing_cadence/.test(e.message)) throw e;
    clients = await db<ClientRow>("GET", `client_accounts?${which}&select=${columns}&order=name.asc&limit=${MAX_CLIENTS_PER_RUN}`);
  }
  const copies = options.dry || test ? [] : await founderEmails();
  const results: ClientOutcome[] = [];
  for (const client of clients) {
    try {
      results.push(await billClient(client, periodEnd, options.dry, copies, test, !!one && !!options.force));
    } catch (e) {
      // Anything unexpected for one client must not stop the others.
      const outcome: ClientOutcome = { clientId: client.id, client: client.name, status: "failed", detail: e instanceof Error ? e.message : String(e) };
      console.error("[weekly-billing] failed for", client.name, e);
      if (!options.dry && !test) await record(outcome, periodEnd);
      results.push(outcome);
    }
  }
  if (!options.dry && !test) await alertStudio(periodEnd, results);
  return { periodEnd, dry: options.dry, results };
}

/**
 * Emails the studio when anything in a run did not go out: a failure, or a client skipped for a reason
 * someone has to fix. Says nothing when every client was sent or had nothing to bill.
 * @param periodEnd The period's last day.
 * @param results What happened for each client.
 */
async function alertStudio(periodEnd: string, results: ClientOutcome[]): Promise<void> {
  const bad = results.filter((r) => r.status === "failed" || r.status === "skipped");
  if (!bad.length) return;
  const to = (process.env.BILLING_ALERT_TO ?? ALERT_TO).split(",").map((s) => s.trim()).filter((s) => EMAIL.test(s));
  if (!to.length) return;
  const sent = results.filter((r) => r.status === "sent");
  const text = [
    `Automatic billing ran for the period ending ${showDay(periodEnd, true)}. ${bad.length} ${bad.length === 1 ? "client was" : "clients were"} not invoiced.`,
    "",
    ...bad.flatMap((r) => [`${r.client}: ${r.status === "failed" ? "FAILED" : "skipped"}`, `  ${r.detail ?? "No reason was recorded."}`, ""]),
    sent.length ? `Sent as normal: ${sent.map((r) => `${r.client} (invoice #${r.invoiceId}, ${showMoney(r.amountCents ?? 0)})`).join(", ")}.` : "No invoice was sent in this run.",
    "",
    "Open the client in Takeover to see the run and finish it by hand.",
  ].join("\n");
  try {
    const { error } = await getResend().emails.send({ from: FROM, to, subject: `Automatic billing: ${bad.length} not invoiced (${bad.map((r) => r.client).join(", ")})`.slice(0, 200), text });
    if (error) console.error("[weekly-billing] the alert email was refused:", error.message);
  } catch (e) {
    console.error("[weekly-billing] the alert email could not be sent:", e);
  }
}
