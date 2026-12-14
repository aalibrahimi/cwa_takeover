import { describe, expect, it } from "bun:test";
import { clockLine, minutesToday, openShift, sittingsToday, spell, standing, type ClockShift } from "../src/lib/clock";

const now = new Date("2026-12-14T20:00:00Z").getTime();
const dayStart = new Date("2026-12-14T08:00:00Z").getTime();
/**
 * A shift with only what the clock reads.
 * @param id Its id.
 * @param clock_in When it was clocked in.
 * @param clock_out When it was clocked out, or null while open.
 * @param last_seen_at The desktop's last stamp, or null for none.
 */
const shift = (id: string, clock_in: string, clock_out: string | null = null, last_seen_at: string | null = null): ClockShift => ({ id, clock_in, clock_out, status: clock_out ? "completed" : "in_progress", last_seen_at });
/**
 * A moment as its hour and minute in UTC, so the test does not depend on where it runs.
 * @param iso The moment.
 */
const at = (iso: string) => iso.slice(11, 16);

describe("the clock on the phone", () => {
  it("nobody is on the clock with no open shift", () => {
    expect(standing([], now)).toEqual({ on: false });
    expect(standing([shift("a", "2026-12-14T15:00:00Z", "2026-12-14T17:00:00Z")], now)).toEqual({ on: false });
  });
  it("the newest open shift is the one a person is on, and a cancelled one is not", () => {
    const rows = [shift("old", "2026-12-14T15:00:00Z"), shift("new", "2026-12-14T18:00:00Z"), { ...shift("x", "2026-12-14T19:00:00Z"), status: "cancelled" }];
    expect(openShift(rows)?.id).toBe("new");
  });
  it("a shift started on the phone has no stamp and is simply on", () => {
    expect(standing([shift("a", "2026-12-14T18:00:00Z")], now)).toEqual({ on: true, id: "a", since: "2026-12-14T18:00:00Z", quietSince: null });
  });
  it("a stamp within the grace is on, and an older one says when the desktop went quiet", () => {
    expect(standing([shift("a", "2026-12-14T18:00:00Z", null, "2026-12-14T19:55:00Z")], now)).toMatchObject({ on: true, quietSince: null });
    expect(standing([shift("a", "2026-12-14T18:00:00Z", null, "2026-12-14T19:10:00Z")], now)).toMatchObject({ on: true, quietSince: "2026-12-14T19:10:00.000Z" });
  });
  it("a stamp from before the clock in goes quiet at the clock in, and one that cannot be read is ignored", () => {
    expect(standing([shift("a", "2026-12-14T18:00:00Z", null, "2026-12-14T17:00:00Z")], now)).toMatchObject({ quietSince: "2026-12-14T18:00:00.000Z" });
    expect(standing([shift("a", "2026-12-14T18:00:00Z", null, "nonsense")], now)).toMatchObject({ on: true, quietSince: null });
  });
  it("today's minutes count closed shifts, the open one up to now, and only what falls in today", () => {
    const rows = [shift("night", "2026-12-14T06:00:00Z", "2026-12-14T09:00:00Z"), shift("morning", "2026-12-14T15:00:00Z", "2026-12-14T16:30:00Z"), shift("open", "2026-12-14T19:15:00Z")];
    expect(minutesToday(rows, now, dayStart)).toBe(60 + 90 + 45);
    expect(sittingsToday(rows, dayStart)).toBe(3);
    expect(sittingsToday([shift("yesterday", "2026-12-14T02:00:00Z", "2026-12-14T07:00:00Z")], dayStart)).toBe(0);
    expect(minutesToday([], now, dayStart)).toBe(0);
  });
  it("a shift opened this very minute is already a sitting", () => {
    expect(sittingsToday([shift("open", new Date(now).toISOString())], dayStart)).toBe(1);
  });
  it("writes minutes as a person reads them", () => {
    expect([0, 45, 60, 185, 59.6].map(spell)).toEqual(["0 m", "45 m", "1 h 0 m", "3 h 5 m", "1 h 0 m"]);
  });
  it("says where the person stands in one line", () => {
    expect(clockLine({ on: false }, 0, at)).toBe("Not clocked in today.");
    expect(clockLine({ on: false }, 1, at)).toBe("Clocked out. 1 sitting today.");
    expect(clockLine({ on: false }, 2, at)).toBe("Clocked out. 2 sittings today.");
    expect(clockLine({ on: true, id: "a", since: "2026-12-14T18:00:00Z", quietSince: null }, 1, at)).toBe("On the clock since 18:00.");
    expect(clockLine({ on: true, id: "a", since: "2026-12-14T18:00:00Z", quietSince: "2026-12-14T19:10:00.000Z" }, 1, at)).toBe("On the clock since 18:00. The desktop last answered at 19:10.");
  });
});
