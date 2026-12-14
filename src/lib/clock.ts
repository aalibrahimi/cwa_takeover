/**
 * clock.ts. The rules of the clock on the phone: whether a person is on the clock, how long they have been
 * today, and the one line that says so.
 *
 * The desktop app clocks a person in when it opens and stamps the open shift as alive while it runs
 * (its src/app/clock/clock.ts). The phone reads the same `shifts` rows and follows the same rules, so the
 * two never disagree: a shift counts from its clock in, today's total counts only what falls in today, and
 * a shift whose last stamp is older than the grace was left open by a desktop that has gone quiet.
 * The phone never stamps a shift. One started here has no stamp, and the desktop carries it on when it opens.
 */

/** How long the desktop can go without stamping a shift before the phone says it has gone quiet. The desktop's own grace. */
export const GRACE_MS = 10 * 60_000;

/** A shift as the phone reads it. */
export interface ClockShift {
  id: string;
  clock_in: string | null;
  clock_out: string | null;
  status?: string | null;
  last_seen_at?: string | null;
}

/** Where a person stands with the clock. `quietSince` is set when the desktop stopped stamping the open shift a while ago. */
export type Standing = { on: false } | { on: true; id: string; since: string; quietSince: string | null };

/**
 * The shift a person is on now: the newest one clocked in and not out. The desktop reads it the same way.
 * @param shifts The person's shifts.
 */
export function openShift(shifts: ClockShift[]): ClockShift | null {
  const open = shifts.filter((s) => s.clock_in && !s.clock_out && (s.status ?? "in_progress") === "in_progress");
  return open.sort((a, b) => new Date(b.clock_in ?? 0).getTime() - new Date(a.clock_in ?? 0).getTime())[0] ?? null;
}

/**
 * Whether a person is on the clock, and since when.
 * @param shifts The person's shifts.
 * @param now The current time, in milliseconds.
 * @param graceMs How long without a stamp still counts as the desktop being there.
 */
export function standing(shifts: ClockShift[], now: number, graceMs: number = GRACE_MS): Standing {
  const open = openShift(shifts);
  if (!open || !open.clock_in) return { on: false };
  const seen = open.last_seen_at ? new Date(open.last_seen_at).getTime() : Number.NaN;
  // Never stamped, or stamped a moment ago: nothing says the shift was left behind.
  if (Number.isNaN(seen) || now - seen <= graceMs) return { on: true, id: open.id, since: open.clock_in, quietSince: null };
  // A stamp can never be before the clock in. If it somehow is, the shift went quiet where it began.
  const quiet = Math.max(seen, new Date(open.clock_in).getTime());
  return { on: true, id: open.id, since: open.clock_in, quietSince: new Date(quiet).toISOString() };
}

/**
 * The minutes clocked today across shifts, counting an open one up to now.
 * @param shifts Today's shifts: clock in, and clock out or null while open.
 * @param now The current time, in milliseconds.
 * @param dayStart The start of today, in milliseconds.
 */
export function minutesToday(shifts: Pick<ClockShift, "clock_in" | "clock_out">[], now: number, dayStart: number): number {
  let ms = 0;
  for (const s of shifts) {
    if (!s.clock_in) continue;
    const from = Math.max(new Date(s.clock_in).getTime(), dayStart);
    const to = s.clock_out ? new Date(s.clock_out).getTime() : now;
    if (to > from) ms += to - from;
  }
  return Math.floor(ms / 60_000);
}

/**
 * How many of the shifts have any time in today.
 * @param shifts The person's shifts.
 * @param dayStart The start of today, in milliseconds.
 */
export const sittingsToday = (shifts: Pick<ClockShift, "clock_in" | "clock_out">[], dayStart: number): number => shifts.filter((s) => !!s.clock_in && (!s.clock_out || new Date(s.clock_out).getTime() > dayStart)).length;

/**
 * Minutes as "45 m" or "3 h 5 m".
 * @param minutes The time.
 */
export function spell(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  return whole < 60 ? `${whole} m` : `${Math.floor(whole / 60)} h ${whole % 60} m`;
}

/**
 * The line under the figure.
 * @param where Where the person stands.
 * @param sittings How many shifts have time in today.
 * @param at Writes a moment the way the page does, such as "9:02 AM".
 */
export function clockLine(where: Standing, sittings: number, at: (iso: string) => string): string {
  if (!where.on) return sittings ? `Clocked out. ${sittings} ${sittings === 1 ? "sitting" : "sittings"} today.` : "Not clocked in today.";
  const since = `On the clock since ${at(where.since)}.`;
  return where.quietSince ? `${since} The desktop last answered at ${at(where.quietSince)}.` : since;
}
