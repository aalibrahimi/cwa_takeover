/**
 * Small shared pieces for the phone app: how money and dates are written, the stroke glyphs, a number that
 * counts up, and the rounded group every section sits in.
 *
 * The look is the calm grouped list of an iPhone app: Ali asked for it (Dec 17, 2026: "the ui looks old and out
 * dated and perhaps to boxy, make them look like Apples ui design") and picked it from two pictures ("I like A
 * a lot"). No square bordered boxes, no letter-spaced capitals: a quiet heading above a rounded grey group,
 * one thing a row, hairlines between rows.
 */

"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/** The quiet label above a figure or a section. */
export const label = "text-[13px] font-medium text-neutral-500";
/** The rounded grey group a list or a figure sits in. */
export const group = "rounded-[20px] bg-[#1c1c1e]";

/**
 * Dollars with no cents, for lists and figures.
 * @param dollars The amount.
 */
export const money = (dollars: number) => `$${Math.round(dollars).toLocaleString("en-US")}`;
/**
 * Minutes as "12 h" or "12.5 h".
 * @param minutes The time.
 */
export const hours = (minutes: number) => `${(Math.round((minutes / 60) * 10) / 10).toLocaleString("en-US")} h`;
/**
 * A time as "3:42 PM" today, or "Nov 28" for another day.
 * @param iso The time.
 */
export const when = (iso: string | number) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
};
/**
 * How many whole days ago a moment was.
 * @param at The moment.
 */
export const daysAgo = (at: string | number | Date) => Math.max(0, Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000));
/**
 * A date as the local day "2026-11-30".
 * @param d The date.
 */
export const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export type GlyphName = "home" | "people" | "more" | "check" | "clock" | "alert" | "up" | "flat" | "down" | "dot" | "arrow" | "menu" | "close" | "back" | "plus" | "bell" | "repeat" | "picture" | "caret" | "calendar";

const PATHS: Record<GlyphName, string> = {
  home: "M2.5 7.5L8 3l5.5 4.5V13h-11z",
  people: "M5.5 7a2 2 0 100-4 2 2 0 000 4zM2 13c0-2 1.5-3.5 3.5-3.5S9 11 9 13M11 7.5a1.75 1.75 0 100-3.5M11.5 9.5c1.5.3 2.5 1.6 2.5 3.5",
  more: "M3.5 8v.01M8 8v.01M12.5 8v.01",
  check: "M3.5 8.5l3 3 6-7",
  clock: "M8 4.5V8l2.5 1.5M14 8A6 6 0 112 8a6 6 0 0112 0z",
  alert: "M8 5.5v3.5M8 11.5v.01M8 2l6.5 11.5h-13L8 2z",
  up: "M4 10l4-4 4 4M4 6l4-4 4 4",
  flat: "M4 6h8M4 10h8",
  down: "M4 6l4 4 4-4M4 10l4 4 4-4",
  dot: "M8 8v.01",
  arrow: "M6 3.5L10.5 8 6 12.5",
  menu: "M2.5 4.5h11M2.5 8h11M2.5 11.5h11",
  close: "M3.5 3.5l9 9M12.5 3.5l-9 9",
  back: "M10 3.5L5.5 8l4.5 4.5",
  plus: "M8 3v10M3 8h10",
  bell: "M4 11V7.5a4 4 0 018 0V11l1.5 1.5h-11L4 11zM6.5 14h3",
  repeat: "M3 7V5.5h9l-2-2M13 9v1.5H4l2 2",
  picture: "M2.5 3.5h11v9h-11zM2.5 10.5l3.5-3 3 2.5 2-1.5 2.5 2M10.5 6.5v.01",
  caret: "M4.5 6.5L8 10l3.5-3.5",
  calendar: "M2.5 4h11v9.5h-11zM2.5 7h11M5.5 2.5v3M10.5 2.5v3",
};

/**
 * A small stroke glyph, drawn in the colour of the text around it.
 * @param name Which glyph.
 * @param size Its width and height in pixels.
 * @param className Extra classes, usually a text colour.
 */
export function Glyph({ name, size = 14, className = "" }: { name: GlyphName; size?: number; className?: string }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={name === "dot" ? 3 : name === "more" ? 2.5 : 1.5} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/**
 * A number that counts up to its value when it first shows, and again when the value changes.
 * @param value The number to land on.
 * @param format How to write it. Whole numbers when left out.
 */
export function CountUp({ value, format = (n: number) => Math.round(n).toLocaleString("en-US") }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = performance.now();
    const begin = from.current;
    const still = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    /**
     * Draws one step of the count.
     * @param now The frame's time.
     */
    const step = (now: number) => {
      const t = still ? 1 : Math.min(1, (now - start) / 520);
      const eased = 1 - (1 - t) ** 3;
      const next = begin + (value - begin) * eased;
      from.current = next;
      setShown(next);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [value]);
  return <span className="tabular-nums">{format(shown)}</span>;
}

/**
 * A section: a quiet heading above a rounded grey group.
 * @param title The heading above the group. Left out for a group with no heading.
 * @param action Something at the right of the heading, such as a link to the full list.
 * @param className Extra classes, usually the grid span.
 * @param flush True when the body runs edge to edge (lists); padded otherwise.
 * @param children The body.
 */
export function Card({ title, action, className = "", flush = false, children }: { title?: string; action?: ReactNode; className?: string; flush?: boolean; children: ReactNode }) {
  return (
    <section className={`flex min-w-0 flex-col ${className}`}>
      {title && (
        <header className="flex items-end justify-between gap-3 px-4 pb-2 pt-1">
          <h2 className="text-[13px] font-medium uppercase tracking-wide text-neutral-500">{title}</h2>
          {action}
        </header>
      )}
      <div className={`min-h-0 flex-1 overflow-hidden ${group} ${flush ? "" : "p-4"}`}>{children}</div>
    </section>
  );
}

/**
 * One figure with its label and a line under it.
 * @param name The label.
 * @param value The number.
 * @param format How to write the number.
 * @param sub The line under it.
 * @param tone "warn" draws the figure in amber, "quiet" in grey. White otherwise.
 * @param onClick Makes the figure a button that goes somewhere.
 */
export function Stat({ name, value, format, sub, tone, onClick }: { name: string; value: number | null; format?: (n: number) => string; sub?: string; tone?: "warn" | "quiet"; onClick?: () => void }) {
  const body = (
    <>
      <p className={label}>{name}</p>
      <p className={`mt-1 text-[28px] font-bold tracking-tight ${tone === "warn" ? "text-orange-400" : tone === "quiet" ? "text-neutral-400" : "text-white"}`}>{value === null ? <span className="text-neutral-700">--</span> : <CountUp value={value} format={format} />}</p>
      {sub && <p className="mt-1.5 text-xs leading-snug text-neutral-500">{sub}</p>}
    </>
  );
  const box = `min-w-0 ${group} px-4 py-3.5 text-left`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${box} transition-colors duration-200 ease-out active:bg-[#2c2c2e]`}>
      {body}
    </button>
  ) : (
    <div className={box}>{body}</div>
  );
}

/**
 * The line a list shows when it has nothing in it.
 * @param children What to say.
 */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-sm leading-snug text-neutral-500">{children}</p>;
}

/**
 * A quiet text button, used for "See all" at the top of a card.
 * @param onClick What it does.
 * @param children Its words.
 */
export function Quiet({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-1 text-xs text-neutral-400 hover:text-white">
      {children}
      <Glyph name="arrow" size={11} />
    </button>
  );
}
