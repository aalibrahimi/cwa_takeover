/**
 * Waiting on a yes: the approvals inbox on the phone's Dashboard. Everything the automation has stopped on
 * until a founder answers, in one card: how many things wait, the places they come from (each with a ring as
 * full as its share of the largest), and under them whatever place is picked. One is always picked.
 *
 * What Claude waits on is answered here with one tap: the round button ticks it, and a second tap puts it
 * back. Emails are answered on Outreach, one tap away. Keys and posts are read here and answered on the
 * desktop. The card is not drawn at all when nothing waits.
 *
 * It reads the same rows as the desktop's inbox, through the signed-in founder's own access, and sorts them
 * with the same rules (`src/lib/approvals.ts`), so the two counts agree.
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getAppSupabase } from "@/lib/appSupabase";
import { approvals, since, type AskGroup, type AskLead, type AskNote, type AskPost, type AskPush } from "@/lib/approvals";
import { Card, CountUp, Glyph } from "./kit";
import type { View } from "./page";

interface Rows {
  leads: AskLead[];
  auto: boolean;
  posts: AskPost[];
  pushes: AskPush[];
  notes: AskNote[];
  /** What could not be read, in plain words. */
  problems: string[];
  /** When they were read. */
  at: Date;
}

const RING_R = 15;
const RING_ROUND = 2 * Math.PI * RING_R;
/** A group's colour as text, so a stroke can take it from currentColor. */
const TONE: Record<AskGroup["tone"], string> = { stopped: "text-red-600", inhand: "text-amber-400" };

/**
 * How many things wait in one place, inside a ring as full as that place's share of the largest. The ring is
 * uncovered from empty when it first shows.
 * @param count How many wait there.
 * @param most How many wait in the fullest place.
 * @param tone The place's colour.
 */
function Ring({ count, most, tone }: { count: number; most: number; tone: AskGroup["tone"] }) {
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  const share = count === 0 ? 0 : Math.min(1, Math.max(0.06, count / Math.max(1, most)));
  return (
    <span className="relative flex h-9 w-9 shrink-0 items-center justify-center">
      <svg viewBox="0 0 36 36" aria-hidden className="absolute inset-0 h-full w-full -rotate-90">
        <circle cx="18" cy="18" r={RING_R} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-neutral-800" />
        <circle cx="18" cy="18" r={RING_R} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className={`${TONE[tone]} transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none`} strokeDasharray={RING_ROUND} strokeDashoffset={drawn ? RING_ROUND * (1 - share) : RING_ROUND} />
      </svg>
      <span className="relative text-[13px] font-semibold tabular-nums text-white">{count}</span>
    </span>
  );
}

/**
 * Reads the rows the inbox is made from, and reads them again when the app comes back to the front.
 * @returns The rows (null until the first read), and a way to change Claude's notes in place after a tick.
 */
function useAskRows(): { rows: Rows | null; setNotes: (change: (notes: AskNote[]) => AskNote[]) => void } {
  const supabase = getAppSupabase();
  const [rows, setRows] = useState<Rows | null>(null);

  const load = useCallback(() => {
    // The same reads as the desktop's inbox, in the same order and to the same limits, so the counts agree.
    void Promise.all([
      supabase.from("leads").select("id, created_at, kind, stage, business, contact_name, email, do_not_contact, notes, draft_subject, draft_body, follow_subject, follow_body, sent_at, follow_sent_at").order("created_at", { ascending: false }).limit(800),
      supabase.from("outreach_state").select("auto").eq("id", 1).maybeSingle(),
      supabase.from("social_posts").select("id, created_at, title, caption, status, account").order("created_at", { ascending: false }).limit(300),
      supabase.from("vault_pushes").select("id, created_at, project, key, status, requested_by, note, recipe, plain_value").order("created_at", { ascending: false }).limit(40),
      supabase.from("claude_notes").select("id, created_at, kind, title, detail, done_at").order("created_at", { ascending: false }).limit(80),
    ]).then(([leads, state, posts, pushes, notes]) => {
      const problems: string[] = [];
      /**
       * Notes a read that failed, in plain words. A table that is not there yet is not a problem: nothing waits in it.
       * @param what What was being read.
       * @param error The failure, if any.
       */
      const note = (what: string, error: { message: string } | null) => {
        if (error && !/does not exist|schema cache|could not find/i.test(error.message)) problems.push(`${what} could not be read: ${error.message}`);
      };
      note("The drafts", leads.error);
      note("The posts", posts.error);
      note("The keys asked for", pushes.error);
      note("What Claude waits on", notes.error);
      setRows({
        leads: (leads.data ?? []) as AskLead[],
        // Until the sending state is known, drafts are taken to go out by themselves, so nothing is claimed to wait that may not.
        auto: state.data ? !!(state.data as { auto: boolean }).auto : true,
        posts: (posts.data ?? []) as AskPost[],
        pushes: (pushes.data ?? []) as AskPush[],
        notes: (notes.data ?? []) as AskNote[],
        problems,
        at: new Date(),
      });
    });
  }, [supabase]);

  useEffect(() => {
    load();
    /** Reads again when the app comes back to the front. */
    const onShow = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [load]);

  const setNotes = useCallback((change: (notes: AskNote[]) => AskNote[]) => setRows((r) => (r ? { ...r, notes: change(r.notes) } : r)), []);
  return { rows, setNotes };
}

/**
 * The approvals inbox.
 * @param go Opens another section of the app.
 * @param className Extra classes, usually the grid span.
 */
export function ApprovalsCard({ go, className = "" }: { go: (view: View) => void; className?: string }) {
  const supabase = getAppSupabase();
  const { rows, setNotes } = useAskRows();
  const [picked, setPicked] = useState<AskGroup["key"] | null>(null);
  // Claude's steps ticked on this visit. They stay in sight, struck through, so a slip of the thumb can be put back.
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState("");

  const inbox = useMemo(() => {
    if (!rows) return null;
    // A step ticked on this visit is still listed, so it is sorted as if it still waited.
    return approvals({ leads: rows.leads, auto: rows.auto, posts: rows.posts, pushes: rows.pushes, notes: rows.notes.map((n) => (ticked[n.id] ? { ...n, done_at: null } : n)), now: rows.at });
  }, [rows, ticked]);

  /**
   * Ticks one of Claude's steps as done, or puts a ticked one back. The tick shows at once and is undone if
   * the save fails.
   * @param id The note's id.
   */
  const tick = async (id: string) => {
    const done = !ticked[id];
    setSaving(id);
    setError("");
    setTicked((t) => ({ ...t, [id]: done }));
    const done_at = done ? new Date().toISOString() : null;
    const { error: failed } = await supabase.from("claude_notes").update({ done_at }).eq("id", id);
    if (failed) {
      setTicked((t) => ({ ...t, [id]: !done }));
      setError(`${done ? "It was not marked done" : "It was not put back"}: ${failed.message}`);
    } else setNotes((notes) => notes.map((n) => (n.id === id ? { ...n, done_at } : n)));
    setSaving(null);
  };

  if (!rows || !inbox) return null;
  if (!inbox.total) {
    // Nothing waits. The card is drawn only to say that a read failed, so a failure is never silent.
    return rows.problems.length ? (
      <Card title="Waiting on a yes" className={className}>
        <p role="alert" className="text-sm leading-snug text-amber-400">{rows.problems.join(" ")}</p>
      </Card>
    ) : null;
  }

  const group = inbox.groups.find((g) => g.key === picked) ?? inbox.groups[0];
  const most = Math.max(...inbox.groups.map((g) => g.asks.length));
  /**
   * How many of a group's asks still wait: the ones not ticked on this visit.
   * @param g The group.
   */
  const left = (g: AskGroup) => g.asks.filter((a) => !ticked[a.id]).length;
  const total = inbox.groups.reduce((sum, g) => sum + left(g), 0);

  return (
    <Card flush title="Waiting on a yes" className={className} action={inbox.oldest ? <span className="text-xs tabular-nums text-neutral-500">the oldest from {since(inbox.oldest, rows.at)}</span> : undefined}>
      <div className="grid min-w-0 lg:grid-cols-[19rem_minmax(0,1fr)]">
        <div className="min-w-0 lg:border-r lg:border-white/[0.08]">
          <div className="flex items-end gap-3 px-4 pb-3 pt-4">
            <p className="text-4xl font-semibold leading-none tracking-tight text-white">
              <CountUp value={total} />
            </p>
            <p className="min-w-0 pb-0.5 text-sm leading-snug text-neutral-300">{total === 0 ? "All answered. Nothing waits on you." : total === 1 ? "thing will not move without you" : "things will not move without you"}</p>
          </div>
          <ul className="border-t border-white/[0.08]">
            {inbox.groups.map((g) => {
              const on = g.key === group.key;
              return (
                <li key={g.key}>
                  <button type="button" aria-pressed={on} onClick={() => setPicked(g.key)} className={`flex min-h-14 w-full items-center gap-3 border-l-2 px-4 py-2 text-left transition-colors ${on ? "border-red-700 bg-neutral-900" : "border-transparent hover:bg-neutral-900/60"}`}>
                    <Ring count={left(g)} most={most} tone={g.tone} />
                    <span className={`min-w-0 flex-1 truncate text-[15px] ${on ? "font-semibold text-white" : "text-neutral-300"}`}>{g.name}</span>
                    <Glyph name="arrow" size={12} className={`transition-transform lg:rotate-0 ${on ? "rotate-90 text-white" : "text-neutral-600"}`} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="flex min-w-0 flex-col border-t border-white/[0.08] lg:border-t-0">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-white/[0.08] px-4 py-3">
            <p className="min-w-0 max-w-prose flex-1 basis-56 text-sm leading-snug text-neutral-200">{group.what}</p>
            {group.answer === "outreach" && (
              <button type="button" onClick={() => go("outreach")} className="flex h-10 shrink-0 items-center gap-2 bg-white px-4 text-sm font-semibold text-black">
                Open Outreach <Glyph name="arrow" size={12} />
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="border-b border-white/[0.08] px-4 py-2.5 text-sm leading-snug text-red-400">
              {error}
            </p>
          )}
          {/* The card keeps its height: a long list scrolls in here. */}
          <ul key={group.key} className="max-h-96 divide-y divide-white/[0.08] overflow-y-auto lg:h-80 lg:max-h-none">
            {group.asks.map((a) => {
              const done = !!ticked[a.id];
              return (
                <li key={a.id} className="flex items-start gap-3 px-4 py-3">
                  {group.answer === "tick" ? (
                    <button type="button" aria-pressed={done} aria-label={done ? `Put back: ${a.title}` : `Done: ${a.title}`} disabled={saving === a.id} onClick={() => void tick(a.id)} className={`-ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-red-700 transition-colors duration-200 ease-out active:scale-95 ${done ? "bg-red-700 text-white" : "text-transparent"}`}>
                      <Glyph name="check" size={18} />
                    </button>
                  ) : (
                    <span aria-hidden className={`ml-1 mt-1.5 h-3 w-3 shrink-0 rounded-full border-2 border-current ${TONE[group.tone]}`} />
                  )}
                  <span className={`min-w-0 flex-1 transition-opacity duration-200 ease-out ${done ? "opacity-50" : ""}`}>
                    <span className="flex items-baseline justify-between gap-3">
                      <span className={`min-w-0 text-[15px] font-semibold leading-snug text-white ${done ? "line-through decoration-neutral-500" : ""}`}>{a.title}</span>
                      <span className="shrink-0 text-xs tabular-nums text-neutral-500">{done ? "done" : since(a.at, rows.at)}</span>
                    </span>
                    {a.detail && <span className="mt-0.5 block break-words text-sm leading-snug text-neutral-300">{a.detail}</span>}
                    {done && <span className="mt-1 block text-xs text-neutral-400">Tap the tick to put it back.</span>}
                  </span>
                </li>
              );
            })}
          </ul>
          {rows.problems.length > 0 && (
            <p role="alert" className="border-t border-white/[0.08] px-4 py-2.5 text-sm leading-snug text-amber-400">
              {rows.problems.join(" ")}
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}
