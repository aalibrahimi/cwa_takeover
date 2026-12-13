/**
 * One row in `job_runs` each time a scheduled job runs, whether or not it found anything to do, so the
 * Takeover desktop app can say when each job last ran and notice one that has stopped
 * (migrations/ops_01_job_runs.sql in the desktop repo). Only this site writes to it.
 */

import { db } from "../app/api/stripe/shared";
import { recordEvent } from "./events";

/** The jobs that record themselves. The names are what the desktop app looks for. */
export type JobName = "weekly-billing" | "invoice-reminders" | "offer-reminders" | "social-publish" | "leads-find" | "leads-send" | "widgets" | "receipts";

/**
 * Records that a job ran. Never throws: the record is the smaller thing, and the table may not exist yet.
 * @param job Which job.
 * @param ok Whether it finished without an error.
 * @param summary What it did, in one line: "1 invoice sent", "Nothing to send".
 */
export async function recordJob(job: JobName, ok: boolean, summary: string): Promise<void> {
  try {
    await db("POST", "job_runs", { job, ok, summary: summary.slice(0, 300) });
    // A failed run is also an event, once an hour at most for the same job, so it shows wherever events do.
    if (!ok) await recordEvent({ kind: "job.failed", title: `The ${job} job failed`, detail: summary, link: "/work?tab=operations", ref: `${job}:${new Date().toISOString().slice(0, 13)}` });
  } catch (e) {
    console.error("[job-runs] could not record", job, e);
  }
}

/**
 * A count with its noun: "1 invoice", "2 invoices".
 * @param n How many.
 * @param word The noun for one.
 */
export const countOf = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
