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
