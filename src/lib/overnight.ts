/**
 * overnight.ts. What ran by itself over the last day, put in order: the scheduled jobs (from `job_runs`) and
 * what Claude finished (the `did` lines of `claude_notes`). The morning brief says it in one push and the
 * phone's Updates page lists it, both from here, so the two always agree.
 *
 * Pure rules only. Nothing here reads the database, so the phone app can import it.
 */

/** One row of `job_runs`. */
export interface JobRun {
  job: string;
  ok: boolean;
  summary: string | null;
  ran_at: string;
}
/** One finished piece of Claude's work: a `did` row of `claude_notes`. */
export interface ClaudeDid {
  title: string;
  at: string;
}
/** One job over the last day. */
export interface OvernightJob {
  /** The job as the database names it, such as "leads-send". */
  job: string;
  /** The job in words, such as "Sending outreach". */
  name: string;
  /** What its newest run said, or its newest failed run when one failed. */
  said: string;
  /** When that run was. */
  at: string;
  /** How many times it ran. */
  runs: number;
  /** True when it failed and a later run finished fine. */
  recovered: boolean;
}
export interface Overnight {
  /** Jobs with a failed run, the newest failure first. */
  failed: OvernightJob[];
  /** Jobs whose every run finished, the newest first. */
  ran: OvernightJob[];
  /** What Claude finished, the newest first. */
  claude: ClaudeDid[];
}

const NAMES: Record<string, string> = {
  "leads-find": "Finding leads",
  "leads-send": "Sending outreach",
  "weekly-billing": "Weekly invoices",
  "invoice-reminders": "Invoice reminders",
  "offer-reminders": "Offer reminders",
  "social-publish": "Social posts",
  widgets: "Reading the outside sources",
  receipts: "Receipts",
};

/**
 * A job's name in words. A job this file has not heard of keeps its own name with spaces for dashes.
 * @param job The job as the database names it.
 */
export const jobName = (job: string): string => {
  const known = NAMES[job];
  if (known) return known;
  const words = job.replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "A job";
};

/**
 * What a run said, fit to read: its first line, without the raw answer a failed request leaves behind.
 * @param summary The run's summary as it was saved.
 */
export const plainSummary = (summary: string | null): string => {
  const first = (summary ?? "").split("\n")[0].split("{")[0].replace(/\s+/g, " ").replace(/[\s:,]+$/, "").trim();
  return first.length > 140 ? `${first.slice(0, 137).trimEnd()}...` : first;
};

/**
 * A count with its noun: "1 job", "2 jobs".
 * @param n How many.
 * @param word The noun for one.
 */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Puts the last day's runs and Claude's finished work in order.
 * @param runs Rows of `job_runs`, in any order.
 * @param notes Claude's `did` lines, in any order.
 * @param since Anything before this moment is left out.
 */
export function overnightOf(runs: JobRun[], notes: ClaudeDid[], since: Date): Overnight {
  const from = since.getTime();
  /**
   * Whether a moment is inside the window.
   * @param at The moment.
   */
  const inside = (at: string) => {
    const t = new Date(at).getTime();
    return !Number.isNaN(t) && t >= from;
  };
  /**
   * Orders two things newest first.
   * @param a One.
   * @param b The other.
   */
  const newest = (a: { at: string }, b: { at: string }) => new Date(b.at).getTime() - new Date(a.at).getTime();
  const byJob = new Map<string, JobRun[]>();
  for (const r of runs) {
    if (!r.job || !inside(r.ran_at)) continue;
    byJob.set(r.job, [...(byJob.get(r.job) ?? []), r]);
  }
  const failed: OvernightJob[] = [];
  const ran: OvernightJob[] = [];
  for (const [job, list] of byJob) {
    list.sort((a, b) => new Date(b.ran_at).getTime() - new Date(a.ran_at).getTime());
    const bad = list.find((r) => !r.ok);
    const shown = bad ?? list[0];
    (bad ? failed : ran).push({ job, name: jobName(job), said: plainSummary(shown.summary), at: shown.ran_at, runs: list.length, recovered: !!bad && list[0].ok });
  }
  return { failed: failed.sort(newest), ran: ran.sort(newest), claude: notes.filter((n) => n.title.trim() && inside(n.at)).sort(newest) };
}

/**
 * The jobs in one sentence: "All 6 jobs ran.", "4 other jobs ran." beside a failure, or that none recorded a run.
 * @param o The last day, in order.
 */
export const jobsLine = (o: Overnight): string => {
  if (o.failed.length) return o.ran.length ? `${count(o.ran.length, "other job")} ran.` : "";
  if (!o.ran.length) return "No job has recorded a run since yesterday.";
  return o.ran.length === 1 ? `${o.ran[0].name} ran.` : `All ${o.ran.length} jobs ran.`;
};

/**
 * Claude's work in one sentence, naming the newest piece, or "" when nothing was finished.
 * @param o The last day, in order.
 */
export const claudeLine = (o: Overnight): string => {
  if (!o.claude.length) return "";
  const last = o.claude[0].title.trim().replace(/[.\s]+$/, "");
  return o.claude.length === 1 ? `Claude finished one thing: ${last}.` : `Claude finished ${o.claude.length} things, the last: ${last}.`;
};
