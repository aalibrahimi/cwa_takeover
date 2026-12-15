/**
 * brief.ts. The words of the morning brief: one push that says what the day holds.
 */
import { countOf } from "./jobRuns";
import { claudeLine, jobsLine, type Overnight } from "./overnight";
import type { Widget } from "./widgets/types";

/** The most a phone shows of a push before it cuts it. */
const MAX = 220;

/**
 * Puts the brief into words.
 * @param due How many open tasks are due today or late.
 * @param calls How many leads are to call.
 * @param drafts How many drafts are waiting to be read.
 * @param sources The newest answer from each source.
 * @param overnight What ran by itself since yesterday morning: the jobs and what Claude finished.
 * @returns The push's title and body. A sentence that would not fit whole is left out, the least pressing first.
 */
export function briefWords(due: number, calls: number, drafts: number, sources: Widget[], overnight: Overnight): { title: string; body: string } {
  const parts: string[] = [];
  if (due) parts.push(`${countOf(due, "task")} due or late`);
  if (calls) parts.push(`${countOf(calls, "lead")} to call`);
  if (drafts) parts.push(`${countOf(drafts, "draft")} to read`);
  const wrong = sources.filter((s) => s.status === "bad").map((s) => s.title);
  const lines = [parts.length ? `${parts.join(", ")}.` : "Nothing is due and nothing is waiting on you."];
  if (wrong.length) lines.push(`Not answering: ${wrong.join(", ")}.`);
  if (overnight.failed.length) lines.push(`Failed overnight: ${overnight.failed.map((j) => j.name).join(", ")}.`);
  lines.push(jobsLine(overnight), claudeLine(overnight));
  let body = "";
  for (const line of lines) {
    if (!line) continue;
    if (!body) body = line.slice(0, MAX);
    else if (body.length + 1 + line.length <= MAX) body += ` ${line}`;
  }
  return { title: "This morning", body };
}
