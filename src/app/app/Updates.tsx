/**
 * Updates: everything the site has told the founders about, newest first, and the switch that turns
 * notifications on for this phone.
 */

"use client";

import { useEffect, useState } from "react";
import { Card, CountUp, Empty, Glyph, label, when, type GlyphName } from "./kit";
import type { Data } from "./data";
import { type Overnight } from "@/lib/overnight";

/**
 * The glyph and colour for a kind of update.
 * @param kind The notification's kind, such as "invoice_paid".
 */
export function updateGlyph(kind: string): { name: GlyphName; tone: string; word: string } {
  if (kind === "billing_failed") return { name: "alert", tone: "text-red-500", word: "Billing failed" };
  if (kind === "invoice_paid") return { name: "check", tone: "text-white", word: "Paid" };
  if (kind === "invoice_reminded") return { name: "bell", tone: "text-amber-400", word: "Reminder sent" };
  if (kind === "task_assigned") return { name: "plus", tone: "text-neutral-400", word: "Task" };
  if (kind === "client_added") return { name: "plus", tone: "text-neutral-400", word: "New client" };
  if (kind === "weekly_summary") return { name: "flat", tone: "text-neutral-400", word: "Friday summary" };
  if (kind === "invoice_created") return { name: "arrow", tone: "text-neutral-400", word: "Invoice made" };
  return { name: "arrow", tone: "text-neutral-400", word: "Invoice sent" };
}

const FILTERS: { key: string; name: string; kinds: string[] | null }[] = [
  { key: "all", name: "All", kinds: null },
  { key: "money", name: "Money", kinds: ["invoice_sent", "invoice_created", "invoice_paid", "invoice_reminded", "billing_failed", "weekly_summary"] },
  { key: "tasks", name: "Tasks", kinds: ["task_assigned"] },
  { key: "clients", name: "Clients", kinds: ["client_added"] },
];

/**
 * Turns notifications on or off for this phone. On an iPhone this only works once the app has been added to
 * the home screen, so it says so when the phone has no way to subscribe.
 * @param token The signed-in person's access token.
 */
export function PushSwitch({ token }: { token: string }) {
  const [state, setState] = useState<"checking" | "unsupported" | "off" | "on" | "blocked">("checking");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setState("unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setState("blocked");
      return;
    }
    // If the service worker never becomes ready, offer the button anyway instead of checking forever.
    const giveUp = window.setTimeout(() => setState((now) => (now === "checking" ? "off" : now)), 4000);
    void navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => setState(sub ? "on" : "off"));
    return () => {
      window.clearTimeout(giveUp);
    };
  }, []);

  /** Asks the phone for permission, subscribes it, and saves the subscription on the site. */
  const turnOn = async () => {
    setBusy(true);
    setNote("");
    try {
      if ((await Notification.requestPermission()) !== "granted") return setState("blocked");
      const { key, error } = (await (await fetch("/api/push/key")).json()) as { key?: string; error?: string };
      if (!key) throw new Error(error ?? "Push is not set up on the site yet.");
      const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
      const res = await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(sub.toJSON()) });
      if (!res.ok) {
        await sub.unsubscribe();
        throw new Error(((await res.json()) as { error?: string }).error ?? "The site could not save this phone.");
      }
      setState("on");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  /** Unsubscribes this phone and removes it from the site. */
  const turnOff = async () => {
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscribe", { method: "DELETE", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setState("off");
    } finally {
      setBusy(false);
    }
  };

  if (state === "checking") return <p className="text-sm text-neutral-500">Checking this device.</p>;
  return (
    <div className="flex flex-col gap-2">
      {state === "on" ? (
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 text-sm text-neutral-300">
            <Glyph name="bell" />
            Notifications are on for this device.
          </span>
          <button type="button" disabled={busy} onClick={() => void turnOff()} className="text-sm text-neutral-500 underline underline-offset-4">
            Turn off
          </button>
        </div>
      ) : state === "unsupported" ? (
        <p className="text-sm leading-snug text-neutral-400">To get notifications on an iPhone, add this page to your home screen first: tap Share, then Add to Home Screen, and open Takeover from there.</p>
      ) : state === "blocked" ? (
        <p className="text-sm leading-snug text-neutral-400">Notifications are blocked for Takeover on this device. Allow them in its settings, then come back.</p>
      ) : (
        <button type="button" disabled={busy} onClick={() => void turnOn()} className="flex w-full items-center justify-center gap-2 bg-red-700 py-3 text-sm font-semibold text-white disabled:opacity-60">
          <Glyph name="bell" />
          {busy ? "Turning on" : "Turn on notifications for this device"}
        </button>
      )}
      {note && <p role="alert" className="text-sm text-red-400">{note}</p>}
    </div>
  );
}

/**
 * What ran by itself in the last 24 hours, which is where the morning push lands. The count leads, a job that
 * failed is always in sight, and the rest (the jobs that ran fine and what Claude finished) opens in place.
 * @param o The last day, in order.
 */
export function OvernightCard({ o }: { o: Overnight }) {
  const [open, setOpen] = useState(false);
  const jobs = o.failed.length + o.ran.length;
  const rest = o.ran.length + o.claude.length;
  /**
   * A count with its noun: "1 job", "2 jobs".
   * @param n How many.
   * @param word The noun for one.
   */
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const said = [
    jobs === 0 ? "No job has recorded a run." : o.failed.length ? `${count(o.failed.length, "job")} failed.` : "None failed.",
    o.claude.length ? `Claude finished ${count(o.claude.length, "thing")}.` : "",
  ].filter(Boolean).join(" ");
  return (
    <Card flush title="Ran by itself · last 24 hours">
      <div className="flex items-end gap-3 px-4 pb-3 pt-4">
        <p className="text-4xl font-semibold leading-none tracking-tight text-white">
          <CountUp value={jobs} />
        </p>
        <p className="min-w-0 pb-0.5 text-sm leading-snug text-neutral-300">
          <span className="block text-white">{jobs === 1 ? "job ran" : "jobs ran"}</span>
          {said}
        </p>
      </div>
      {o.failed.length > 0 && (
        <ul className="border-t border-white/[0.08]">
          {o.failed.map((j) => (
            <li key={j.job} className="flex items-start gap-3 border-l-2 border-red-600 px-4 py-3">
              <Glyph name="alert" className="mt-0.5 text-red-500" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="text-[15px] leading-snug text-white">{j.name} failed</span>
                  <span className="shrink-0 text-xs text-neutral-500">{when(j.at)}</span>
                </span>
                {j.said && <span className="mt-0.5 block break-words text-sm leading-snug text-neutral-300">{j.said}</span>}
                {j.recovered && <span className="mt-0.5 block text-sm leading-snug text-neutral-400">It has run fine since.</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {rest > 0 && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between gap-3 border-t border-white/[0.08] px-4 py-3 text-left text-sm text-neutral-300 hover:text-white">
            <span>{open ? "Hide them" : [o.ran.length ? `${o.ran.length} ran fine` : "", o.claude.length ? `${o.claude.length} finished by Claude` : ""].filter(Boolean).join(", ")}</span>
            <Glyph name="caret" className={`transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
          {open && (
            <ul className="max-h-80 divide-y divide-white/[0.08] overflow-y-auto border-t border-white/[0.08]">
              {o.claude.map((c) => (
                <li key={`${c.at}-${c.title}`} className="flex items-start gap-3 px-4 py-3">
                  <Glyph name="check" className="mt-0.5 text-white" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className={label}>Claude</span>
                      <span className="shrink-0 text-xs text-neutral-500">{when(c.at)}</span>
                    </span>
                    <span className="mt-1 block text-[15px] leading-snug text-white">{c.title}</span>
                  </span>
                </li>
              ))}
              {o.ran.map((j) => (
                <li key={j.job} className="flex items-start gap-3 px-4 py-3">
                  <Glyph name="repeat" className="mt-0.5 text-neutral-400" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="text-[15px] leading-snug text-white">{j.name}</span>
                      <span className="shrink-0 text-xs text-neutral-500">{j.runs > 1 ? `${j.runs} times, last ${when(j.at)}` : when(j.at)}</span>
                    </span>
                    {j.said && <span className="mt-0.5 block break-words text-sm leading-snug text-neutral-300">{j.said}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

/**
 * The Updates section.
 * @param data Everything read from the database.
 * @param token The signed-in person's access token, for the notifications switch.
 */
export function Updates({ data, token }: { data: Data; token: string }) {
  const [filter, setFilter] = useState("all");
  const kinds = FILTERS.find((f) => f.key === filter)?.kinds ?? null;
  const rows = data.updates.filter((u) => !kinds || kinds.includes(u.kind));
  return (
    <div className="grid gap-3 p-3 lg:grid-cols-12 lg:items-start lg:gap-4 lg:p-6">
      <div className="flex flex-col gap-3 lg:col-span-4 lg:gap-4">
        <OvernightCard o={data.overnight} />
        <Card title="This device">
          <PushSwitch token={token} />
        </Card>
        <Card title="What you are told about">
          <ul className="flex flex-col gap-2 text-sm leading-snug text-neutral-300">
            <li>An invoice made, sent, paid or reminded.</li>
            <li>Automatic billing that failed.</li>
            <li>A task either founder gives you.</li>
            <li>A new client.</li>
            <li>A chat message, in General or sent to you.</li>
            <li>The Friday summary.</li>
            <li>Each morning, one push: what is due, and what ran or failed overnight.</li>
          </ul>
        </Card>
      </div>
      <Card
        flush
        className="lg:col-span-8"
        title={`Updates · ${rows.length}`}
        action={
          <div role="tablist" aria-label="Filter updates" className="flex rounded-[9px] bg-[#1c1c1e] p-0.5">
            {FILTERS.map((f) => (
              <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)} className={`rounded-[7px] px-2.5 py-1 text-xs font-semibold transition-colors duration-200 ease-out ${filter === f.key ? "bg-[#636366] text-white" : "text-neutral-400"}`}>
                {f.name}
              </button>
            ))}
          </div>
        }
      >
        {rows.length === 0 ? (
          <Empty>{data.updates.length === 0 ? "Nothing yet. Invoices, payments, new clients and tasks given to you show here." : "Nothing of this kind yet."}</Empty>
        ) : (
          <ul className="divide-y divide-white/[0.08]">
            {rows.map((u) => {
              const g = updateGlyph(u.kind);
              return (
                <li key={u.id} className="flex items-start gap-3 px-4 py-3.5">
                  <Glyph name={g.name} className={`mt-0.5 ${g.tone}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className={label}>{g.word}</span>
                      <span className="shrink-0 text-xs text-neutral-600">{when(u.created_at)}</span>
                    </span>
                    <span className="mt-1 block text-[15px] leading-snug text-white">{u.title}</span>
                    {u.body && <span className="mt-0.5 block text-sm leading-snug text-neutral-400">{u.body}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
