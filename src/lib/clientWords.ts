/**
 * What a client reads about the work done for them: on an invoice email, on the invoice PDF and on their own
 * page. A client is shown a short written account, never the studio's own log. That means no commit messages,
 * no repository or file names, no counts of commits, and no day-by-day list.
 *
 * The time entries are the material. Some notes were typed by a person; others were filled in from commits
 * ("3 commits on Revora: ..."). Axon turns all of it into a few plain paragraphs. When Axon cannot be reached,
 * or writes something that still reads like the log, the fallback is built only from the notes a person
 * typed, and from a plain sentence when there are none. A commit note is never shown to a client either way.
 */

import { askAxon, type AxonAsk } from "./axon";

/** The most notes handed to Axon, and the longest one, so one huge entry cannot crowd out the rest. */
const MAX_NOTES = 80;
const MAX_NOTE_CHARS = 600;
/** The longest paragraph let through. Longer means the model did not do what it was asked. */
const MAX_PARAGRAPH_CHARS = 700;

export type AccountSize = "invoice" | "page";

/**
 * Whether a note was filled in from commits rather than typed by a person.
 * @param note The entry's description.
 */
export const isCommitNote = (note: string): boolean => /^\s*\d+\s+commits?\s+on\b/i.test(note);

/**
 * Whether text still reads like the studio's log: it speaks of commits, or carries a file name, or an
 * identifier with an underscore (a repository or a function). Such text is not shown to a client.
 * @param text The text to check.
 */
export const readsLikeTheLog = (text: string): boolean => /\bcommit(s|ted)?\b/i.test(text) || /\b[\w-]+\.(tsx?|jsx?|json|py|sql|md|rs|css|ya?ml|toml)\b/i.test(text) || /\b[A-Za-z]+_[A-Za-z_]+\b/.test(text);

/**
 * The notes a person typed, tidied: commit notes and placeholders dropped, repeats dropped, each ended with a
 * full stop. Safe to show a client as they are.
 * @param descriptions The entries' descriptions.
 */
export function typedNotes(descriptions: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of descriptions) {
    const note = (raw ?? "").replace(/\s+/g, " ").trim();
    if (!note || isCommitNote(note) || readsLikeTheLog(note) || /^(client work|work on the project)\.?$/i.test(note)) continue;
    const key = note.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const sentence = note.charAt(0).toUpperCase() + note.slice(1);
    out.push(/[.!?)]$/.test(sentence) ? sentence : `${sentence}.`);
  }
  return out;
}

/**
 * The account used when Axon cannot write one: the notes a person typed, as one paragraph each, or one plain
 * sentence when nobody typed any. Never empty, and never a commit note.
 * @param descriptions The entries' descriptions.
 */
export function fallbackAccount(descriptions: (string | null | undefined)[]): string[] {
  const notes = typedNotes(descriptions).slice(0, 6);
  return notes.length ? notes : ["Development work on your project."];
}

/**
 * What Axon is asked for.
 * @param size "invoice" for the work one invoice covers; "page" for the last two months on the client's page.
 */
const ask = (size: AccountSize): AxonAsk => ({
  maxTokens: size === "invoice" ? 420 : 700,
  keys: ["paragraphs"],
  ask: [
    `Write a short account of the work a web studio did for the client named in \`client\`, for the client to read ${size === "invoice" ? "on their invoice" : "on their account page"}.`,
    "`notes` is the studio's own log for the period: some lines were typed by a person, others are raw commit messages. It is your material, not your wording.",
    "Write for someone who is not a developer. Say what now exists or works better for them, and what was looked after, grouped by what it is about.",
    "Never mention commits or how many, repositories, branches, files, functions, variables, libraries, package updates by name, error names, dates, days of the week, hours, or money. Do not quote a note.",
    "Use only what the notes support. Do not add features, results, plans or promises that are not in them. If the notes are thin, write less.",
    `${size === "invoice" ? "One or two short paragraphs" : "Two to four short paragraphs"}, each two to four plain sentences. No greeting, no sign-off, no headings, no list markers. Refer to the studio as "we".`,
    'Shape: {"paragraphs":["",""]}',
  ].join("\n"),
});

/**
 * The account of the work a client reads. Never throws and never comes back empty: when Axon fails, answers
 * with nothing usable, or writes something that still reads like the log, the fallback is used.
 * @param clientName The client's name.
 * @param descriptions The descriptions of the entries the account covers.
 * @param size "invoice" for one invoice's work; "page" for the client's page.
 * @returns The paragraphs, and whether Axon wrote them.
 */
export async function clientAccount(clientName: string, descriptions: (string | null | undefined)[], size: AccountSize): Promise<{ paragraphs: string[]; written: boolean }> {
  const notes = [...new Set(descriptions.map((d) => (d ?? "").replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, MAX_NOTES).map((n) => n.slice(0, MAX_NOTE_CHARS));
  const fallback = { paragraphs: fallbackAccount(descriptions), written: false };
  if (!notes.length) return fallback;
  try {
    const asked = await askAxon(ask(size), JSON.stringify({ client: clientName, notes }));
    if (!asked.ok) {
      console.error("[client words] no account:", asked.error, asked.providerCode ?? "");
      return fallback;
    }
    const raw = Array.isArray(asked.result.paragraphs) ? asked.result.paragraphs : [];
    const paragraphs = raw.map((p) => (typeof p === "string" ? p.replace(/\s+/g, " ").trim() : "")).filter(Boolean);
    const most = size === "invoice" ? 2 : 4;
    if (!paragraphs.length || paragraphs.length > most + 1 || paragraphs.some((p) => p.length > MAX_PARAGRAPH_CHARS || readsLikeTheLog(p))) {
      console.error("[client words] the account was not usable, so the typed notes are shown instead");
      return fallback;
    }
    return { paragraphs: paragraphs.slice(0, most), written: true };
  } catch (e) {
    console.error("[client words] no account:", e);
    return fallback;
  }
}
