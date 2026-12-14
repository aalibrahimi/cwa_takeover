/**
 * outreach.ts. What the two outreach jobs need to run with no desktop open: who the emails are from, which
 * trades and cities to look in, how many may go out a day, and which drafts may go.
 *
 * The sender, the plan and the portfolio are also kept in the desktop app (src/app/leads/store.ts and
 * leads.ts there), which uses its own copy when a founder runs Find by hand. Change both when one changes.
 */

import type { Sender } from "./leads";

/** Who every cold email is from, and what it may say. Set on Dec 9, 2026. */
export const SENDER: Sender = {
  name: "Ali Alibrahimi, Atlas Studio",
  address: "1060 Lincoln Ave, Suite 20 #1202, San Jose, CA 95125, United States",
  services: "Websites built from scratch, redesigns, and hosting and upkeep, for local businesses.",
  proof: ["23 sites shipped across 4 countries", "Most sites are live in about 18 days"],
  offer: "A site built and run for them as a subscription: $199 a month, no setup fee. It includes hosting, edits whenever they need them, a quote request form and review requests.",
  // Only live sites at their own address. A trade with no line here gets no portfolio sentence.
  portfolio: ["NOIR Detailing House | https://noir-detailing.vercel.app | auto detailing", "Knoz Al-Najah | https://www.knozalnajah.com/en | restaurant"],
};

/** The trades looked for, as typed into a listing search. */
export const TRADES = ["junk removal and hauling", "auto detailing", "general contractor", "jardineria landscaping"];
/** The cities looked in. */
export const CITIES = ["San Jose, CA", "Santa Clara, CA", "Campbell, CA", "Milpitas, CA", "Sunnyvale, CA"];
/** The most cold emails sent in one day. Held at 5 until a separate sending domain is settled. */
export const DAILY_CAP = 5;
/** How many searches one run of the finder makes. All twenty are covered every five days. */
export const SEARCHES_PER_RUN = 4;

/**
 * The searches one run makes: the next few of every trade in every city, by the day, so each run looks
 * somewhere the last one did not.
 * @param now The current time.
 * @returns Each search as its trade, its city and the words sent to the listing search.
 */
export function searchesFor(now: Date): { trade: string; city: string; query: string }[] {
  const all = CITIES.flatMap((city) => TRADES.map((trade) => ({ trade, city, query: `${trade} in ${city}` })));
  const day = Math.floor(now.getTime() / 86_400_000);
  return Array.from({ length: SEARCHES_PER_RUN }, (_, i) => all[(day * SEARCHES_PER_RUN + i) % all.length]);
}

/**
 * The moment today began in California, where the day's cap is counted.
 * @param now The current time.
 * @returns That moment as an ISO time.
 */
export function dayStart(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now);
  const of = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return new Date(now.getTime() - (((of("hour") % 24) * 60 + of("minute")) * 60 + of("second")) * 1000 - now.getMilliseconds()).toISOString();
}

/** A lead, as far as sending needs it. */
export interface Sendable {
  id: string;
  business: string | null;
  email: string | null;
  stage: string;
  kind: string;
  draft_subject: string | null;
  draft_body: string | null;
  do_not_contact: boolean;
  call_only: boolean | null;
  approved_at: string | null;
  created_at: string;
}

/**
 * Which drafts go out now: written, addressed, not marked to call or to leave alone, and said yes to,
 * oldest first, up to what is left of the day's cap. With `auto` on, a draft needs no yes.
 * @param leads The drafted leads.
 * @param sentToday How many cold emails already went out today.
 * @param auto True when drafts go out without a yes on each.
 */
export function toSend(leads: Sendable[], sentToday: number, auto: boolean): Sendable[] {
  const room = Math.max(0, DAILY_CAP - sentToday);
  return leads
    .filter((l) => l.kind === "lead" && l.stage === "drafted" && !!l.email && !!l.draft_subject && !!l.draft_body && !l.do_not_contact && !l.call_only && (auto || !!l.approved_at))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(0, room);
}

/**
 * Whether a request carries the cron secret.
 * @param req The request.
 * @param equal A constant-time comparison of two buffers of the same length.
 */
export function cronAuthorized(req: Request, equal: (a: Buffer, b: Buffer) => boolean): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const got = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  if (!got || got.length !== expected.length) return false;
  try {
    return equal(Buffer.from(got), Buffer.from(expected));
  } catch {
    return false;
  }
}

/** A lead as the phone's Outreach page reads it from the database. */
export interface PhoneRow {
  id: string;
  business: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  stage: string;
  kind: string;
  lead_group: string | null;
  call_only: boolean | null;
  place_id: string | null;
  draft_subject: string | null;
  draft_body: string | null;
  why: string | null;
  notes: string | null;
  do_not_contact: boolean;
  sent_at: string | null;
  created_at: string;
}

/** A Google Maps listing as read just now. Shown, never saved. */
export interface PhoneListing {
  id: string;
  name: string;
  phone: string | null;
  rating: number | null;
  reviews: number;
}

/** How the website starts the note on a draft it would not send. */
export const HELD = "Held, not sent:";

/**
 * What is written down when a founder stops sending by hand from the phone. It is kept as the reason, so the
 * phone and the desktop both say who stopped it and when.
 * @param who The founder's name as the app knows it, or empty.
 * @param now The current time.
 */
export function stoppedByHand(who: string, now: Date): string {
  const day = now.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
  return `${who.trim() || "A founder"} stopped it from the phone on ${day}. Nothing goes out until sending is allowed again.`;
}

/**
 * When the website next sends: 17:30 UTC on a weekday.
 * @param now The current time.
 */
export function nextSend(now: Date): Date {
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 17, 30));
  while (at <= now || at.getUTCDay() === 0 || at.getUTCDay() === 6) at.setUTCDate(at.getUTCDate() + 1);
  return at;
}

/**
 * Outreach as the phone shows it: who to call, the drafts waiting, and what went out today.
 * A lead to call with a number comes before one without, and the better reviewed first. A lead found on
 * Google Maps takes its name, number and rating from its listing as read now.
 * @param rows The leads that are open: new ones to call, drafted ones, and those written to lately.
 * @param listings The listings read for the leads that have a place ID.
 * @param now The current time.
 */
export function phoneOutreach(rows: PhoneRow[], listings: PhoneListing[], now: Date) {
  const byPlace = new Map(listings.map((l) => [l.id, l]));
  const real = rows.filter((r) => r.kind === "lead" && !r.do_not_contact);
  const toCall = real
    .filter((r) => r.stage === "new" && (r.call_only || (!r.email && !!r.phone)))
    .map((r) => {
      const listing = r.place_id ? byPlace.get(r.place_id) : undefined;
      return {
        id: r.id,
        name: r.business?.trim() || listing?.name || "A Google Maps listing",
        phone: r.phone ?? listing?.phone ?? null,
        rating: listing?.rating ?? null,
        reviews: listing?.reviews ?? 0,
        fromMaps: !!listing,
        why: r.lead_group === "none" ? "No website" : r.lead_group === "social" ? "A social page for a website" : r.why?.trim() || "",
        website: r.website,
        called: /(^|\s)Called /.test(r.notes ?? ""),
      };
    })
    .sort((a, b) => Number(a.called) - Number(b.called) || Number(!!b.phone) - Number(!!a.phone) || b.reviews - a.reviews);
  const drafts = real
    .filter((r) => r.stage === "drafted" && !!r.email && !!r.draft_body?.trim())
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((r) => ({ id: r.id, name: r.business?.trim() || r.email!, to: r.email!, subject: r.draft_subject ?? "", body: r.draft_body!, why: r.why ?? "", held: r.notes?.startsWith(HELD) ? r.notes.slice(HELD.length).trim().replace(/\.$/, "") : "" }));
  const sent = real
    .filter((r) => r.stage === "sent" && !!r.sent_at && r.sent_at >= dayStart(now))
    .sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)))
    .map((r) => ({ id: r.id, name: r.business?.trim() || r.email || "Someone", at: r.sent_at! }));
  return { toCall, drafts, sent };
}
