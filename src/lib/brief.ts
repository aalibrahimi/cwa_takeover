/**
 * brief.ts. The words of the morning brief: one push that says what the day holds.
 */
import { countOf } from "./jobRuns";
import type { Widget } from "./widgets/types";

/**
 * Puts the brief into words.
 * @param due How many open tasks are due today or late.
 * @param calls How many leads are to call.
 * @param drafts How many drafts are waiting to be read.
 * @param sources The newest answer from each source.
 * @param failed The jobs that failed since yesterday morning.
 * @returns The push's title and body.
 */
export function briefWords(due: number, calls: number, drafts: number, sources: Widget[], failed: string[]): { title: string; body: string } {
  const parts: string[] = [];
  if (due) parts.push(`${countOf(due, "task")} due or late`);
  if (calls) parts.push(`${countOf(calls, "lead")} to call`);
  if (drafts) parts.push(`${countOf(drafts, "draft")} to read`);
  const wrong = sources.filter((s) => s.status === "bad").map((s) => s.title);
  const lines = [parts.length ? `${parts.join(", ")}.` : "Nothing is due and nothing is waiting on you."];
  if (wrong.length) lines.push(`Not answering: ${wrong.join(", ")}.`);
  if (failed.length) lines.push(`Failed overnight: ${failed.join(", ")}.`);
  if (!wrong.length && !failed.length) lines.push("Everything that runs by itself ran.");
  return { title: "This morning", body: lines.join(" ").slice(0, 220) };
}
