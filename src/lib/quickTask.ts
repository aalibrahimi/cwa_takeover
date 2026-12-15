/**
 * quickTask.ts. The rules of the line a task is added from on the phone. A title and Add is all a task
 * needs. Everything else is optional: it is typed into the same line, or chosen from the small buttons
 * under it, which keep their last choice. The shorthand is the desktop app's own (its src/app/tasks/quick.ts):
 *
 *   Fix the invoice footer @hanif #revora ! fri
 *
 *   @name    who it is for (the start of a username is enough; @me is you)
 *   #place   the client or project it is for (the start of the name, spaces left out)
 *   !        high priority (!low for low)
 *   a day    as the last words: tomorrow, fri, next fri, dec 12, 12/15, in 3 days, eom (all of them in taskDates.ts)
 *
 * A word that matches nobody and nothing is left in the title, so a title can still hold an @ or a #.
 */

import { trailingDay } from "./taskDates";

export type Priority = "high" | "medium" | "low";

/** A place a task can be for. Its value is "" for the company, a client's id, or "<client>/<project>". */
export interface QuickPlace {
  value: string;
  label: string;
}

export interface Quick {
  /** The title with the shorthand taken out. */
  title: string;
  /** The username the task is for, when one was typed. */
  assignee: string | null;
  /** The value of the place it is for, when one was typed. */
  place: string | null;
  priority: "high" | "low" | null;
  /** The day it is due, at the end of that day, when one was typed. */
  due: Date | null;
  /** The due day as typed, tidied ("Fri", "Tomorrow"). */
  dueLabel: string | null;
}

/** How the desktop orders priorities in its `priorityOrder` column. */
const ORDER: Record<Priority, number> = { high: 3, medium: 2, low: 1 };

/**
 * A name with only its letters and digits, in lower case, so "Booking API" matches "bookingapi".
 * @param s The name.
 */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Every place a task can be for: the company first, then each client followed by its open projects.
 * @param clients Every client.
 * @param projects Every project.
 */
export function placesFor(clients: { id: string; name: string }[], projects: { id: string; client_id: string; name: string; status: string }[]): QuickPlace[] {
  return [
    { value: "", label: "Company" },
    ...clients.flatMap((c) => [{ value: c.id, label: c.name }, ...projects.filter((p) => p.client_id === c.id && p.status !== "done").map((p) => ({ value: `${c.id}/${p.id}`, label: `${c.name} · ${p.name}` }))]),
  ];
}

/**
 * The people a typed @name could mean, the closest first.
 * @param typed What was typed after the @.
 * @param people Everyone a task can be given to.
 */
export function matchPeople(typed: string, people: string[]): string[] {
  const q = squash(typed);
  if (!q) return people;
  return [...people.filter((p) => squash(p).startsWith(q)), ...people.filter((p) => !squash(p).startsWith(q) && squash(p).includes(q))];
}

/**
 * The places a typed #name could mean, the closest first. A client comes before its projects.
 * @param typed What was typed after the #.
 * @param places Every place a task can be for.
 */
export function matchPlaces(typed: string, places: QuickPlace[]): QuickPlace[] {
  const q = squash(typed);
  if (!q) return places;
  return [...places.filter((p) => squash(p.label).startsWith(q)), ...places.filter((p) => !squash(p.label).startsWith(q) && squash(p.label).includes(q))];
}

/**
 * Reads one typed line into a task.
 * @param text What was typed.
 * @param me The signed-in person's username, for @me.
 * @param people Everyone a task can be given to.
 * @param places Every place a task can be for.
 * @param today The day it is typed on.
 */
export function parseQuick(text: string, me: string, people: string[], places: QuickPlace[], today: Date = new Date()): Quick {
  const out: Quick = { title: "", assignee: null, place: null, priority: null, due: null, dueLabel: null };
  const kept: string[] = [];
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    if (word.startsWith("@") && word.length > 1) {
      const isMe = word.slice(1).toLowerCase() === "me";
      const who = isMe ? me : matchPeople(word.slice(1), people)[0];
      if (who && (isMe || (squash(word.slice(1)) && squash(who).includes(squash(word.slice(1)))))) {
        out.assignee = who;
        continue;
      }
    }
    if (word.startsWith("#") && word.length > 1) {
      const where = matchPlaces(word.slice(1), places)[0];
      if (where && squash(word.slice(1)) && squash(where.label).includes(squash(word.slice(1)))) {
        out.place = where.value;
        continue;
      }
    }
    if (/^!+$/.test(word) || /^!(high|hi|urgent)$/i.test(word)) {
      out.priority = "high";
      continue;
    }
    if (/^!low$/i.test(word)) {
      out.priority = "low";
      continue;
    }
    kept.push(word);
  }
  // A day only counts as the last thing typed, so "Plan Friday's call" keeps its Friday. A line that is
  // only a day is a title, not a date.
  const day = trailingDay(kept, today);
  if (day) {
    kept.splice(-day.taken);
    out.due = day.due;
    out.dueLabel = day.label;
  }
  out.title = kept.join(" ");
  return out;
}

/**
 * What the word being typed could be finished as, when it starts with @ or #.
 * @param text What was typed so far.
 * @param people Everyone a task can be given to.
 * @param places Every place a task can be for.
 */
export function suggestQuick(text: string, people: string[], places: QuickPlace[]): { kind: "person" | "place"; label: string; insert: string }[] {
  const word = /(\S+)$/.exec(text)?.[1] ?? "";
  if (word.startsWith("@")) return matchPeople(word.slice(1), people).slice(0, 5).map((p) => ({ kind: "person" as const, label: p, insert: `@${squash(p)}` }));
  // The company has nothing to type: a task is for the company unless a client is named.
  if (word.startsWith("#")) return matchPlaces(word.slice(1), places.filter((p) => p.value)).slice(0, 5).map((p) => ({ kind: "place" as const, label: p.label, insert: `#${squash(p.label)}` }));
  return [];
}

/**
 * The typed line with its last word swapped for a suggestion, ready for the next word.
 * @param text What was typed so far.
 * @param insert The suggestion's shorthand ("@hanif").
 */
export const takeSuggestion = (text: string, insert: string) => `${text.replace(/\S+$/, insert)} `;

/**
 * The priority a tap on the priority button moves to: medium, then high, then low, then round again.
 * @param p The priority it shows now.
 */
export const nextPriority = (p: Priority): Priority => (p === "medium" ? "high" : p === "high" ? "low" : "medium");

/**
 * The day a date box holds ("2026-12-18"), as the end of that day. Null when the box is empty or unreadable.
 * @param value What the date box holds.
 */
export function dayFromInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 0, 0);
  return d.getMonth() === Number(m[2]) - 1 ? d : null;
}

/**
 * The row a new task is saved as, with the same columns the desktop app writes. The client and project are
 * only sent for a client task, so a company task saves on any database.
 * @param task The task: its title, who it is for, who gave it, the place's value, its priority and the day it is due.
 */
export function newTaskRow(task: { title: string; to: string; by: string; place: string; priority: Priority; due: Date | null }) {
  const [clientId, projectId] = task.place.split("/");
  return {
    title: task.title.trim(),
    description: "",
    label: clientId ? "Client" : "Personal",
    status: "to-do",
    priority: task.priority,
    priorityOrder: ORDER[task.priority],
    assignee: [task.to],
    deadline: task.due ? task.due.toISOString() : "",
    company: "CodeWithAli",
    assigned_by: task.by,
    completed_at: null,
    ...(clientId ? { client_id: clientId, ...(projectId ? { client_project_id: projectId } : {}) } : {}),
  };
}

/**
 * What the line is about to do beyond adding a title, in a few words: "to Hanif, for Revora, high priority, due Fri".
 * Empty when the task is a plain one for yourself and the company.
 * @param task Who it is for, the place's label, its priority and the due day as short text.
 * @param me The signed-in person's username.
 */
export function quickSummary(task: { to: string; placeLabel: string; isCompany: boolean; priority: Priority; dueLabel: string | null }, me: string): string {
  return [task.to.toLowerCase() === me.toLowerCase() ? "" : `to ${task.to}`, task.isCompany ? "" : `for ${task.placeLabel}`, task.priority === "medium" ? "" : `${task.priority} priority`, task.dueLabel ? `due ${task.dueLabel}` : ""].filter(Boolean).join(", ");
}
