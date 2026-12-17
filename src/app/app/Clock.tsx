/**
 * The clock on the phone: how long you have been on the clock today, and one button to clock in or out.
 * It reads and writes the same `shifts` rows as the desktop app, so a shift started here is the one the
 * desktop carries on when it opens, and one the desktop started can be ended here.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { getAppSupabase } from "@/lib/appSupabase";
import { clockLine, minutesToday, sittingsToday, spell, standing, type ClockShift } from "@/lib/clock";
import { CountUp, label, when } from "./kit";
import type { Me } from "./data";

/** How long a shift made here is planned for. The desktop plans the same four hours. */
const PLANNED_MS = 4 * 3_600_000;

/**
 * The clock card.
 * @param me The signed-in person.
 * @param className Extra classes, usually the grid span.
 */
export function ClockCard({ me, className = "" }: { me: Me; className?: string }) {
  const supabase = getAppSupabase();
  // Null until the first read has answered.
  const [shifts, setShifts] = useState<ClockShift[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  /** Reads the open shift and every shift with time in today. Gives the rows back, or null when the read failed. */
  const read = useCallback(async (): Promise<ClockShift[] | null> => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const { data, error: failed } = await supabase.from("shifts").select("id, clock_in, clock_out, status, last_seen_at").eq("user_supa_id", me.id).not("clock_in", "is", null).or(`clock_out.is.null,clock_out.gte.${start.toISOString()}`);
    if (failed) {
      setError(`The clock could not be read: ${failed.message}`);
      return null;
    }
    const rows = (data ?? []) as ClockShift[];
    setShifts(rows);
    setNow(Date.now());
    return rows;
  }, [supabase, me.id]);

  // Read on landing, every minute, and when the app comes back to the front. The figure moves every half minute.
  useEffect(() => {
    if (!me.id) return;
    void read();
    const reading = window.setInterval(() => void read(), 60_000);
    const ticking = window.setInterval(() => setNow(Date.now()), 30_000);
    /** Reads again when the app comes back to the front. */
    const onShow = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.clearInterval(reading);
      window.clearInterval(ticking);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [read, me.id]);

  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const where = standing(shifts ?? [], now);
  const minutes = minutesToday(shifts ?? [], now, dayStart);

  /** Clocks in now, unless a shift was opened somewhere else in the meantime. */
  const clockIn = async () => {
    setBusy(true);
    setError("");
    const fresh = await read();
    if (fresh && !standing(fresh, Date.now()).on) {
      const at = new Date();
      const { error: failed } = await supabase.from("shifts").insert({ user_supa_id: me.id, username: me.username, starts_at: at.toISOString(), ends_at: new Date(at.getTime() + PLANNED_MS).toISOString(), clock_in: at.toISOString(), status: "in_progress", type: "shift", created_by: me.id });
      if (failed) setError(`Clocking in did not work: ${failed.message}`);
      await read();
    }
    setBusy(false);
  };
  /**
   * Ends the open shift.
   * @param id The shift.
   * @param at When it ended, as an ISO time.
   */
  const clockOut = async (id: string, at: string) => {
    setBusy(true);
    setError("");
    const { error: failed } = await supabase.from("shifts").update({ clock_out: at, ends_at: at }).eq("id", id).is("clock_out", null);
    if (failed) setError(`Clocking out did not work: ${failed.message}`);
    await read();
    setBusy(false);
  };

  const primary = "h-10 rounded-full px-5 text-[15px] font-semibold transition-transform duration-200 ease-out active:scale-95 disabled:opacity-50";
  return (
    <section aria-label="Clock" className={`flex min-w-0 items-center gap-4 rounded-[20px] px-4 py-4 ${where.on ? "bg-gradient-to-br from-[#3a0d16] to-[#1c1c1e] to-70%" : "bg-[#1c1c1e]"} ${className}`}>
      <div className="min-w-0 flex-1">
        <p className={`${label} flex items-center gap-2`}>
          <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${where.on ? "bg-emerald-500 motion-safe:animate-pulse" : "bg-neutral-700"}`} />
          Clock
        </p>
        <p className="mt-1 text-[30px] font-bold tracking-tight text-white">
          {shifts === null ? <span className="text-neutral-700">--</span> : <CountUp value={minutes} format={spell} />}
          <span className="ml-2 text-sm font-normal tracking-normal text-neutral-400">today</span>
        </p>
        <p className="mt-1.5 text-xs leading-snug text-neutral-300">{shifts === null ? (error ? "" : "Reading the clock") : clockLine(where, sittingsToday(shifts, dayStart), when)}</p>
        {error && (
          <p role="alert" className="mt-1.5 text-xs leading-snug text-red-400">
            {error}
          </p>
        )}
      </div>
      {shifts !== null && (
        <div className="flex shrink-0 flex-col items-stretch gap-2">
          {where.on ? (
            <>
              <button type="button" disabled={busy} onClick={() => void clockOut(where.id, new Date().toISOString())} className={`${primary} bg-white text-black`}>
                Clock out
              </button>
              {where.quietSince && (
                <button type="button" disabled={busy} onClick={() => void clockOut(where.id, where.quietSince as string)} className="text-xs text-neutral-400 underline underline-offset-4 hover:text-white disabled:opacity-50">
                  End it at {when(where.quietSince)}
                </button>
              )}
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => void clockIn()} className={`${primary} bg-red-700 text-white`}>
              Clock in
            </button>
          )}
        </div>
      )}
    </section>
  );
}
