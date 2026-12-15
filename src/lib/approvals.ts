/**
 * approvals.ts. Everything the automation has stopped on until a founder says yes, group by group, for the
 * card on the phone's Dashboard. The rules are the desktop inbox's (CWA-Manager, `src/app/ops/approvals.ts`
 * and the rules it reads from Leads, Social, Keys and Claude), copied here so the phone's count and the
 * desktop's count agree. Change one and change the other.
 *
 * What differs is how each group is answered from a phone: Claude's steps are ticked in place, emails are
 * answered on the phone's Outreach page, and keys and posts are answered on the desktop.
 *
 * Pure rules only. Nothing here reads the database, so the phone app can import it.
 */

/** What a held draft's note starts with. The same words as `HELD` in outreach.ts. */
export const HELD_NOTE = "Held, not sent:";
/** What a held clip's title ends with. */
export const HELD_TITLE = " (held)";
/** The most emails that go out in a day. The same number as `DAILY_CAP` in outreach.ts. */
export const DAILY_CAP = 5;
/** A follow-up is due this many days after the first email. */
export const FOLLOW_AFTER_DAYS = 4;
const DAY = 86_400_000;
/** The two Instagram pages by name. */
const PAGE_NAMES = { atlas: "Atlas Studio", clips: "The Quick Cut" };

/** The columns of a lead these rules read. */
export interface AskLead {
  id: string;
  created_at: string;
  kind: string;
  stage: string;
  business: string | null;
  contact_name: string | null;
  email: string | null;
  do_not_contact: boolean | null;
  notes: string | null;
  draft_subject: string | null;
  draft_body: string | null;
  follow_subject: string | null;
  follow_body: string | null;
  sent_at: string | null;
  follow_sent_at: string | null;
}
/** The columns of a social post these rules read. */
export interface AskPost {
  id: string;
  created_at: string;
  title: string;
  caption: string | null;
  status: string;
  /** Which page it is for. Absent or null on the studio's own. */
  account?: string | null;
}
/** The columns of a vault row these rules read. Never a value. */
export interface AskPush {
  id: string;
  created_at: string;
  project: string;
  key: string;
  status: string;
  requested_by: string;
  note: string | null;
  recipe?: string | null;
  plain_value?: string | null;
}
/** The columns of one of Claude's notes these rules read. */
export interface AskNote {
  id: string;
  created_at: string;
  kind: string;
  title: string;
  detail: string | null;
  done_at: string | null;
}

/** One thing waiting for a yes. */
export interface Ask {
  id: string;
  /** What it is, by name. */
  title: string;
  /** One line more: the reason, the subject, or what to do. */
  detail: string;
  /** Since when it has waited, as an ISO time. */
  at: string;
}

/** The things waiting in one place. */
export interface AskGroup {
  key: "held" | "emails" | "keys" | "claude" | "posts" | "clips";
  name: string;
  /** What these are and where a yes is given, in a sentence. */
  what: string;
  /** "stopped" for something the checks stopped, "inhand" for something ready and waiting. */
  tone: "stopped" | "inhand";
  /** How it is answered from the phone: ticked in place, on the Outreach page, or only on the desktop. */
  answer: "tick" | "outreach" | "desktop";
  /** Longest wait first. */
  asks: Ask[];
}

export interface ApprovalInputs {
  leads: AskLead[];
  /** True when the website sends drafts by itself, so a draft needs no yes. */
  auto: boolean;
  posts: AskPost[];
  /** The vault's rows. */
  pushes: AskPush[];
  /** Claude's notes. */
  notes: AskNote[];
  now: Date;
}

/**
 * Whether a moment is on the same local day as now.
 * @param at The moment, or null.
 * @param now The current time.
 */
const today = (at: string | null, now: Date) => !!at && new Date(at).toDateString() === now.toDateString();

/**
 * A lead's name as a person reads it.
 * @param l The lead.
 */
const nameOf = (l: AskLead) => l.business?.trim() || l.contact_name?.trim() || l.email || "Someone";

/**
 * Sorts asks so the longest wait is on top.
 * @param asks The asks.
 */
const oldestFirst = (asks: Ask[]) => [...asks].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

/**
 * The drafts the checks are holding back, each with the reason.
 * @param leads Every lead.
 */
export const heldDrafts = (leads: AskLead[]) => leads.filter((l) => l.stage === "drafted" && !!l.notes?.startsWith(HELD_NOTE)).map((lead) => ({ lead, why: lead.notes!.slice(HELD_NOTE.length).trim().replace(/\.$/, "") }));

/**
 * The emails ready to go out today: follow-ups that are due first, then drafted first emails, oldest first,
 * as many as the day still has room for. A lead with no address, one that asked not to be written to, and
 * anything that is not a possible client are never in it.
 * @param leads Every lead.
 * @param now The current time.
 */
export function readyToday(leads: AskLead[], now: Date): { lead: AskLead; kind: "follow" | "first"; subject: string }[] {
  const ok = leads.filter((l) => l.kind === "lead" && !l.do_not_contact && !!l.email);
  const sentToday = leads.filter((l) => today(l.sent_at, now)).length + leads.filter((l) => today(l.follow_sent_at, now)).length;
  const room = Math.max(0, DAILY_CAP - sentToday);
  const follow = ok
    .filter((l) => l.stage === "sent" && !l.follow_sent_at && !!l.follow_body?.trim() && !!l.sent_at && now.getTime() - new Date(l.sent_at).getTime() >= FOLLOW_AFTER_DAYS * DAY)
    .sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at)))
    .map((lead) => ({ lead, kind: "follow" as const, subject: lead.follow_subject?.trim() || `Re: ${lead.draft_subject ?? ""}`.trim() }));
  const first = ok
    .filter((l) => l.stage === "drafted" && !!l.draft_subject?.trim() && !!l.draft_body?.trim())
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((lead) => ({ lead, kind: "first" as const, subject: lead.draft_subject!.trim() }));
  return [...follow, ...first].slice(0, room);
}

/**
 * Everything waiting on a yes, group by group. A group with nothing in it is left out, so an empty inbox is
 * an empty list. Stopped things come first, then what only a founder can supply, then what is ready to read.
 * @param x The rows from Leads, Social, Keys and Claude, and the current time.
 * @returns The groups, how many things wait in all, and since when the oldest has waited.
 */
export function approvals(x: ApprovalInputs): { groups: AskGroup[]; total: number; oldest: string | null } {
  const held = heldDrafts(x.leads);
  const heldIds = new Set(held.map((h) => h.lead.id));
  // With sending by itself on, a draft goes out with no yes. With it off, today's batch waits for Send on the desktop.
  const ready = x.auto ? [] : readyToday(x.leads, x.now).filter((b) => !heldIds.has(b.lead.id));
  const drafts = x.posts.filter((p) => p.status === "draft").sort((a, b) => a.created_at.localeCompare(b.created_at));
  /**
   * A draft post as an ask.
   * @param p The post.
   */
  const post = (p: AskPost): Ask => ({ id: p.id, title: p.title.replace(HELD_TITLE, "").trim(), detail: (p.caption ?? "").trim().split("\n")[0], at: p.created_at });
  /**
   * Whether a post is for the clips page.
   * @param p The post.
   */
  const clip = (p: AskPost) => p.account === "clips";
  const all: AskGroup[] = [
    { key: "held", name: "Emails held back", what: "The checks stopped these drafts before they went out. Read each one on Outreach, and drop it there or rewrite it on the desktop.", tone: "stopped", answer: "outreach", asks: held.map((h) => ({ id: h.lead.id, title: nameOf(h.lead), detail: h.why, at: h.lead.created_at })) },
    { key: "emails", name: "Emails to send", what: "Sending by itself is off, so today's emails wait. Read them on Outreach. They go when Send is pressed on the desktop, or when sending by itself is turned back on.", tone: "inhand", answer: "outreach", asks: ready.map((b) => ({ id: b.lead.id, title: nameOf(b.lead), detail: b.kind === "follow" ? `Follow-up: ${b.subject}` : b.subject, at: b.kind === "follow" ? (b.lead.sent_at ?? b.lead.created_at) : b.lead.created_at })) },
    { key: "keys", name: "Keys to paste", what: "Each is a value only you have. It is pasted on the desktop, in Keys on Operations, and never from a phone.", tone: "inhand", answer: "desktop", asks: x.pushes.filter((r) => r.status === "requested" && !r.recipe && !r.plain_value).map((r) => ({ id: r.id, title: `${r.key} on ${r.project}`, detail: r.note?.trim() || `Asked for by ${r.requested_by === "claude" ? "Claude" : r.requested_by}`, at: r.created_at })) },
    { key: "claude", name: "Claude is waiting", what: "Steps only you can take. Tick one when it is done and Claude carries on.", tone: "inhand", answer: "tick", asks: x.notes.filter((n) => n.kind === "waiting" && !n.done_at).map((n) => ({ id: n.id, title: n.title, detail: n.detail ?? "", at: n.created_at })) },
    { key: "posts", name: `Posts for ${PAGE_NAMES.atlas}`, what: "Written and waiting to be read. A post is approved on the desktop, on Social, because its pictures are made there.", tone: "inhand", answer: "desktop", asks: drafts.filter((p) => !clip(p)).map(post) },
    { key: "clips", name: `Clips for ${PAGE_NAMES.clips}`, what: "Held for a yes. A clip is approved on the desktop, on Social, where it is given its day.", tone: "inhand", answer: "desktop", asks: drafts.filter(clip).map(post) },
  ];
  const groups = all.filter((g) => g.asks.length > 0).map((g) => ({ ...g, asks: oldestFirst(g.asks) }));
  const every = groups.flatMap((g) => g.asks);
  return { groups, total: every.length, oldest: every.length ? oldestFirst(every)[0].at : null };
}

/**
 * How long ago a moment was, in a few words: "just now", "40 min ago", "5h ago", "yesterday", "3 days ago".
 * The same words as the desktop's Operations page.
 * @param at The moment.
 * @param now The current time.
 */
export function since(at: string | number, now: Date): string {
  const ms = now.getTime() - new Date(at).getTime();
  if (ms < 90_000) return "just now";
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  if (ms < DAY) return `${Math.round(ms / 3_600_000)}h ago`;
  const days = Math.round(ms / DAY);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
