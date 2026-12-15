/**
 * taskDates.ts. Reading a day from words, for the line a task is added from on the phone. It is the desktop
 * app's own reader (its src/app/tasks/dates.ts), kept word for word so a day typed on the phone means the
 * same day it would on the desktop. Everything a person would type for a day:
 *
 *   today, tonight, tomorrow (tmr)            fri, friday, this fri        next fri (the one in next week)
 *   next week, next month                     this weekend, eow, eom, eoy
 *   in 3 days, in 2 weeks, in a month         3d, 2w, +10
 *   dec 12, december 12th, 12 dec             12/15, 12/15/27, 12-15       the 15th, 15th
 *
 * A day is the end of that day (23:59), the way every other task date is stored. A month and day that has
 * already gone by this year means next year.
 */

export interface Day {
  due: Date;
  /** The day as short text: "Today", "Fri", "Fri, Dec 12", "Jan 4, 2028". */
  label: string;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const COUNTS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 };

/**
 * Which entry of a list of names a typed word means: at least its first three letters ("fri", "sept").
 * @param word What was typed.
 * @param names The full names.
 */
const named = (word: string, names: string[]) => (word.length < 3 ? -1 : names.findIndex((n) => n.startsWith(word)));

/**
 * A day as short text.
 * @param due The day.
 * @param today The day it is read on.
 */
export function dayLabel(due: Date, today: Date = new Date()): string {
  const a = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const b = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
  const days = Math.round((b - a) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 1 && days < 7) return due.toLocaleDateString("en-US", { weekday: "short" });
  if (due.getFullYear() !== today.getFullYear()) return due.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return due.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/**
 * The day a phrase means, or null when it is not a day.
 * @param phrase What was typed: one to four words, any case.
 * @param today The day it is typed on.
 */
export function readDay(phrase: string, today: Date = new Date()): Day | null {
  const text = phrase
    .toLowerCase()
    .trim()
    .replace(/[.,;!]+$/, "")
    .replace(/^(by|on|due|before|until|till)\s+/, "")
    .replace(/^the\s+(?=\d)/, "")
    .replace(/\s+/g, " ");
  if (!text) return null;
  /**
   * The day a number of days from today.
   * @param days How many days ahead.
   */
  const ahead = (days: number): Day => on(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days));
  /**
   * A date as a Day.
   * @param d The date.
   */
  function on(d: Date): Day {
    d.setHours(23, 59, 0, 0);
    return { due: d, label: dayLabel(d, today) };
  }
  /**
   * A month and day, this year or the next one it falls in. Null when there is no such date.
   * @param month The month, 0 to 11.
   * @param day The day of the month.
   * @param year The year, when one was typed.
   */
  const monthDay = (month: number, day: number, year?: number): Day | null => {
    if (month < 0 || month > 11 || day < 1 || day > 31) return null;
    const y = year === undefined ? today.getFullYear() : year < 100 ? 2000 + year : year;
    let d = new Date(y, month, day);
    if (d.getMonth() !== month) return null;
    if (year === undefined && d.getTime() < new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) d = new Date(y + 1, month, day);
    return on(d);
  };
  const dow = today.getDay();

  if (text === "today" || text === "tod" || text === "tonight") return ahead(0);
  if (text === "tomorrow" || text === "tmr" || text === "tmrw" || text === "tom") return ahead(1);
  if (text === "next week") return { ...ahead(7), label: "Next week" };
  if (text === "next month") {
    const d = new Date(today.getFullYear(), today.getMonth() + 1, today.getDate());
    // The 31st of a month with 30 days: its last day.
    return on(d.getMonth() === (today.getMonth() + 1) % 12 ? d : new Date(today.getFullYear(), today.getMonth() + 2, 0));
  }
  if (text === "this weekend" || text === "the weekend") return ahead((6 - dow + 7) % 7);
  if (text === "eow" || text === "end of week" || text === "end of the week") return ahead((5 - dow + 7) % 7);
  if (text === "eom" || text === "end of month" || text === "end of the month") return on(new Date(today.getFullYear(), today.getMonth() + 1, 0));
  if (text === "eoy" || text === "end of year" || text === "end of the year") return on(new Date(today.getFullYear(), 11, 31));

  // A weekday: the next one, and today's own name means a week from now. "this" lets it be today.
  const wd = /^(this |next )?([a-z]+)$/.exec(text);
  if (wd) {
    const day = named(wd[2], WEEKDAYS);
    if (day >= 0) {
      if (wd[1] === "next ") {
        // The one in next week, weeks starting on Monday.
        const toMonday = (8 - dow) % 7 || 7;
        return ahead(toMonday + ((day + 6) % 7));
      }
      const gap = (day - dow + 7) % 7;
      return ahead(wd[1] === "this " ? gap : gap || 7);
    }
  }

  // "in 3 days", "in a week", "in 2 months".
  const span = /^in (\d+|[a-z]+) (d|day|days|w|wk|wks|week|weeks|mo|month|months)$/.exec(text);
  if (span) {
    const n = /^\d+$/.test(span[1]) ? Number(span[1]) : COUNTS[span[1]];
    if (!n || n > 730) return null;
    if (span[2].startsWith("mo")) return on(new Date(today.getFullYear(), today.getMonth() + n, today.getDate()));
    return ahead(n * (span[2].startsWith("w") ? 7 : 1));
  }
  // "3d", "2w", "+10".
  const short = /^\+?(\d{1,3})(d|w)$/.exec(text) ?? /^\+(\d{1,3})()$/.exec(text);
  if (short) return ahead(Number(short[1]) * (short[2] === "w" ? 7 : 1));

  // "dec 12", "december 12th", "dec 12 2027", and "12 dec".
  const md = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(text);
  if (md && named(md[1], MONTHS) >= 0) return monthDay(named(md[1], MONTHS), Number(md[2]), md[3] ? Number(md[3]) : undefined);
  const dm = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)(?:,? (\d{4}))?$/.exec(text);
  if (dm && named(dm[2], MONTHS) >= 0) return monthDay(named(dm[2], MONTHS), Number(dm[1]), dm[3] ? Number(dm[3]) : undefined);

  // "12/15", "12/15/27", "12-15": month first.
  const slash = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(text);
  if (slash) return monthDay(Number(slash[1]) - 1, Number(slash[2]), slash[3] ? Number(slash[3]) : undefined);

  // "15th": the next 15th.
  const nth = /^(\d{1,2})(?:st|nd|rd|th)$/.exec(text);
  if (nth) {
    const day = Number(nth[1]);
    for (let m = 0; m < 3; m++) {
      const d = new Date(today.getFullYear(), today.getMonth() + m, day);
      if (d.getDate() === day && (m > 0 || day >= today.getDate())) return on(d);
    }
  }
  return null;
}

/**
 * The day a line of words ends with, if it ends with one: the longest run of up to four last words that
 * reads as a day. A line that is nothing but a day has no day: it is a title.
 * @param words The line, split into words.
 * @param today The day it is typed on.
 */
export function trailingDay(words: string[], today: Date = new Date()): (Day & { taken: number }) | null {
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    const day = readDay(words.slice(-n).join(" "), today);
    if (!day) continue;
    // "Call the bank by friday": the "by" goes with the day, as long as a title is left.
    const lead = /^(by|on|due|before|until|till)$/i.test(words[words.length - n - 1] ?? "") && words.length - n - 1 >= 1 ? 1 : 0;
    return { ...day, taken: n + lead };
  }
  return null;
}
