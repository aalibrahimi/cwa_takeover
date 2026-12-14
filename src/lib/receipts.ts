/**
 * receipts.ts. Business expenses, read from receipt emails. Pure rules, no network: which emails count as
 * receipts, what each one says was paid, and which of them the database does not hold yet.
 *
 * The reading rules are a copy of the desktop app's (src/app/money/receipts.ts in CWA-Manager), so the job
 * that stores receipts and the card that shows them agree. Change both together. Mail from anyone not on
 * the list is never read, so nothing personal can land here.
 */

/** A service the business pays for, and the address its receipts come from. */
export interface BillingSender {
  /** The name shown in the app. */
  vendor: string;
  /** Lower-case text the sender's address must contain. */
  from: string;
  /** For receipts sent on a vendor's behalf: the subject must name the vendor too. */
  subject?: string;
  /** How often it is normally charged. */
  cadence: "monthly" | "yearly";
}

/** The only senders whose mail may be read for expenses. The B2B site's route asks Gmail for the same list. */
export const BILLING_SENDERS: BillingSender[] = [
  { vendor: "Vercel", from: "invoice+statements@vercel.com", cadence: "monthly" },
  { vendor: "Supabase", from: "invoice+statements@supabase.com", cadence: "monthly" },
  { vendor: "ElevenLabs", from: "@stripe.com", subject: "eleven labs", cadence: "monthly" },
  { vendor: "Plaid", from: "system@sent-via.netsuite.com", subject: "plaid", cadence: "monthly" },
  { vendor: "Hostinger", from: "@info.hostinger.com", cadence: "yearly" },
];

/** A receipt email, as the B2B site's /api/gmail/receipts returns it. */
export interface ReceiptMail {
  id: string;
  sender: string;
  subject: string;
  /** The plain text of the body. It is read here and never stored. */
  body: string;
  /** When it arrived, ISO. */
  date: string;
}

/** One payment the business made. */
export interface Expense {
  /** The email it was read from, so the same receipt is never counted twice. */
  mailId: string;
  vendor: string;
  amountCents: number;
  /** YYYY-MM-DD, the day the receipt arrived. */
  paidOn: string;
  cadence: "monthly" | "yearly";
  /** What was bought, when the receipt says ("Pro", "codewithali.com"). */
  what: string | null;
  /** The last four digits of the card it was paid with, when the receipt says. Never more than four. */
  cardLast4: string | null;
}

/** A payment the database already holds, as much of it as the rules need. */
export interface KnownExpense {
  vendor: string;
  amount_cents: number;
  paid_on: string;
  mail_id: string | null;
}

/**
 * Which billing sender an email is from, or null when it is from nobody on the list.
 * @param sender The From address.
 * @param subject The subject line.
 */
export function billingSender(sender: string, subject: string): BillingSender | null {
  const from = sender.toLowerCase();
  const about = subject.toLowerCase();
  return BILLING_SENDERS.find((s) => from.includes(s.from) && (!s.subject || about.includes(s.subject))) ?? null;
}

/** Amounts as receipts write them: "$20.00", "20.19 USD", "$1,204.50". */
const MONEY = /\$\s?(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})|(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})\s?USD/g;

/**
 * The amount paid, in cents, read from a receipt's text. A line that says what was paid ("Amount paid",
 * "Total paid", "has been charged") wins; failing that, the first amount in the text. Null when there is none.
 * @param text The receipt's plain text.
 */
export function amountPaid(text: string): number | null {
  const flat = text.replace(/\s+/g, " ");
  const cents = (m: RegExpMatchArray) => Number((m[1] ?? m[3]).replace(/,/g, "")) * 100 + Number(m[2] ?? m[4]);
  for (const label of [/amount paid:?/i, /total paid/i, /\$[\d,]+\.\d{2} has been charged/i]) {
    const at = flat.search(label);
    if (at < 0) continue;
    // "has been charged" follows its amount; the other labels come before theirs.
    const near = label.source.includes("charged") ? flat.slice(at, at + 40) : flat.slice(at, at + 60);
    const m = [...near.matchAll(MONEY)][0];
    if (m) return cents(m);
  }
  const first = [...flat.matchAll(MONEY)][0];
  return first ? cents(first) : null;
}

/**
 * What was bought, for the receipts that say so in a way that can be read safely.
 * @param vendor The service that was paid.
 * @param text The receipt's plain text.
 */
function whatFor(vendor: string, text: string): string | null {
  const flat = text.replace(/\s+/g, " ");
  if (vendor === "Hostinger") return flat.match(/([a-z0-9-]+\.[a-z]{2,}) is renewed/i)?.[1] ?? null;
  if (vendor === "Vercel") return /\bPro Qty/i.test(flat) ? "Pro" : null;
  if (vendor === "ElevenLabs") return flat.match(/(\w+) \(per subscription\)/i)?.[1] ?? null;
  return null;
}

/**
 * The last four digits of the card a receipt says it was paid with, or null when it names none. Only the
 * wordings receipts use for a card are read ("Paid on December 10, 2026 with Visa - 4242", "Payment method:
 * Visa - 4242", "card ending in 4242"), and only ever four digits: a longer run of digits is not a last four
 * and is left alone, so a whole card number can never be kept.
 * @param text The receipt's plain text.
 */
export function cardLast4(text: string): string | null {
  const flat = text.replace(/\s+/g, " ");
  const four = "(?<!\\d)(\\d{4})(?!\\d)";
  const mark = "[-\u2013\u2014\u2022\u00b7*.]";
  for (const wording of [
    new RegExp(`Paid on [A-Za-z]+ \\d{1,2}, \\d{4} with (?:[A-Za-z]+ ){0,2}${mark} ?${four}`, "i"),
    new RegExp(`Payment method:? (?:[A-Za-z]+ ){0,2}(?:${mark} ?)+${four}`, "i"),
    new RegExp(`card ending (?:in |with )?${four}`, "i"),
  ]) {
    const m = flat.match(wording);
    if (m) return m[1];
  }
  return null;
}

/**
 * Reads one email as an expense. Null when the sender is not on the list, or no amount can be found: a
 * receipt that cannot be read is left out, never guessed.
 * @param mail The email.
 */
export function readReceipt(mail: ReceiptMail): Expense | null {
  const who = billingSender(mail.sender, mail.subject);
  if (!who) return null;
  const amountCents = amountPaid(mail.body);
  if (amountCents === null) return null;
  return { mailId: mail.id, vendor: who.vendor, amountCents, paidOn: mail.date.slice(0, 10), cadence: who.cadence, what: whatFor(who.vendor, mail.body), cardLast4: cardLast4(mail.body) };
}

/** A day in milliseconds. */
const DAY = 86_400_000;

/**
 * How far back to ask Gmail for receipts: a week before the newest receipt already held, so one that
 * arrived late is still caught, or a hundred days when none is held yet.
 * @param known The payments the database holds.
 * @param now The time of the run.
 */
export function readSince(known: KnownExpense[], now: Date): string {
  const newest = known.filter((k) => k.mail_id).map((k) => k.paid_on).sort().pop();
  const from = newest ? Date.parse(`${newest}T00:00:00Z`) - 7 * DAY : now.getTime() - 100 * DAY;
  return new Date(from).toISOString();
}

/**
 * Sorts the emails Gmail returned into payments to store and emails that could not be read. An email is
 * left out when the database already holds it by its ID, or holds the same service and amount within a day
 * of it (the same payment, stored under another ID or typed in by hand).
 * @param mails The emails from the B2B site's receipts route.
 * @param known The payments the database holds.
 * @returns The new payments, oldest first, and the subjects of listed senders' emails with no amount in them.
 */
export function newExpenses(mails: ReceiptMail[], known: KnownExpense[]): { add: Expense[]; unread: string[] } {
  const ids = new Set(known.map((k) => k.mail_id).filter(Boolean));
  const held = [...known];
  const add: Expense[] = [];
  const unread: string[] = [];
  for (const mail of [...mails].sort((a, b) => a.date.localeCompare(b.date))) {
    if (ids.has(mail.id)) continue;
    if (!billingSender(mail.sender, mail.subject)) continue;
    const e = readReceipt(mail);
    if (!e) {
      unread.push(mail.subject.slice(0, 80));
      continue;
    }
    const day = Date.parse(`${e.paidOn}T00:00:00Z`);
    if (held.some((k) => k.vendor === e.vendor && k.amount_cents === e.amountCents && Math.abs(Date.parse(`${k.paid_on}T00:00:00Z`) - day) <= DAY)) continue;
    ids.add(e.mailId);
    held.push({ vendor: e.vendor, amount_cents: e.amountCents, paid_on: e.paidOn, mail_id: e.mailId });
    add.push(e);
  }
  return { add, unread };
}

/**
 * An amount in cents as dollars: 2000 is "$20.00".
 * @param cents The amount.
 */
export const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
