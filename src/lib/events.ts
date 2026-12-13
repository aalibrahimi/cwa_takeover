/**
 * events.ts. One record of what just happened, from every part of the business: a job failed, a post went
 * out, an invoice was paid. Each part writes a row to `events`; Home, the phone and the morning brief read.
 *
 * Writing an event is always the smaller thing: it never throws and never holds up the work it describes.
 * Needs in the database: migrations/widgets_01_snapshots.sql (in the desktop repo).
 */
import { db } from "../app/api/stripe/shared";

/** What happened, in the shape the table keeps. */
export interface EventInput {
  /** The kind of thing, in a word or two with dots: "job.failed", "post.published", "invoice.paid". */
  kind: string;
  /** What happened, in a sentence a founder would say. */
  title: string;
  /** Anything worth adding. */
  detail?: string;
  /** Where in the app it is seen, as a path. */
  link?: string;
  /** What it is about, so the same thing is not written twice: an id, or a name and a day. */
  ref?: string;
}

/**
 * Writes one event. Never throws. The same kind and ref a second time is quietly left out.
 * @param e What happened.
 */
export async function recordEvent(e: EventInput): Promise<void> {
  try {
    await db("POST", "events", { kind: e.kind, title: e.title.slice(0, 200), detail: e.detail?.slice(0, 500) ?? null, link: e.link ?? null, ref: e.ref ?? null });
  } catch {
    // A duplicate, or the table is not there yet. Either way the work that caused it has already been done.
  }
}
