/**
 * Outreach on the phone: who to call, the drafts waiting to go, and what went out today.
 *
 * A lead to call is a row with its number as the thing to tap. Opening the row says what was found and takes
 * what happened on the call. A draft opens in place to be read, and can be dropped. Whether sending is on,
 * when it next goes, and why it stopped if it has, is one line at the top, with the stop beside it.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, Empty, Glyph, when } from "./kit";

interface ToCall {
  id: string;
  name: string;
  phone: string | null;
  rating: number | null;
  reviews: number;
  fromMaps: boolean;
  why: string;
  website: string | null;
  called: boolean;
}
interface Draft {
  id: string;
  name: string;
  to: string;
  subject: string;
  body: string;
  why: string;
  held: string;
}
interface Loaded {
  toCall: ToCall[];
  drafts: Draft[];
  sent: { id: string; name: string; at: string }[];
  auto: boolean;
  paused: string | null;
  next: string;
  cap: number;
}

const quiet = "text-sm text-neutral-400 underline underline-offset-4 hover:text-white disabled:opacity-50";

/**
 * The Outreach page.
 * @param token The signed-in person's access token, for the site's own routes.
 */
export function Outreach({ token }: { token: string }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/app/outreach", { headers: { authorization: `Bearer ${token}` } });
      const got = (await res.json()) as Loaded & { error?: string };
      if (!res.ok) throw new Error(got.error ?? "Outreach could not be read.");
      setData(got);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Outreach could not be read.");
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Makes one change, then reads the page again.
   * @param change What to change: the action, and the lead it is about or the setting.
   */
  const act = async (change: { action: string; id?: string; on?: boolean }) => {
    setBusy(true);
    try {
      const res = await fetch("/api/app/outreach", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(change) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "That was not saved.");
      setOpen(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That was not saved.");
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <div className="p-4">{error ? <Empty>{error}</Empty> : <Empty>Reading outreach</Empty>}</div>;
  const next = new Date(data.next).toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" });
  const ready = data.drafts.filter((d) => !d.held);
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 p-3 lg:p-6">
      {error && <p className="border border-amber-500/40 px-4 py-3 text-sm text-amber-300">{error}</p>}

      {data.paused ? (
        <div className="border border-red-800 bg-red-950/40 px-4 py-3">
          <p className="text-sm font-semibold text-white">Sending is stopped</p>
          <p className="mt-1 text-sm leading-snug text-neutral-300">{data.paused}</p>
          <button type="button" disabled={busy} onClick={() => void act({ action: "resume" })} className={`${quiet} mt-2 text-white`}>
            I have looked. Allow sending again
          </button>
        </div>
      ) : (
        <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-1 text-sm text-neutral-400">
          <span>{data.auto ? `Drafts go out by themselves, ${data.cap} each weekday. Next ${next}.` : "Drafts wait for a yes on the desktop. Nothing goes out by itself."}</span>
          <span className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <button type="button" disabled={busy} onClick={() => void act({ action: "auto", on: !data.auto })} className={quiet}>
              {data.auto ? "Wait for a yes" : "Send by themselves"}
            </button>
            <button type="button" disabled={busy} onClick={() => void act({ action: "stop" })} className={`${quiet} text-white decoration-red-700`}>
              Stop all sending
            </button>
          </span>
        </p>
      )}

      <Card title={`To call · ${data.toCall.length}`} flush>
        {data.toCall.length === 0 ? (
          <Empty>Nobody to call. The finder adds leads each morning.</Empty>
        ) : (
          <ul className="divide-y divide-white/[0.08]">
            {data.toCall.map((l) => {
              const on = open === l.id;
              return (
                <li key={l.id} className={l.called ? "opacity-60" : ""}>
                  <div className="flex items-center gap-3 px-4 py-3">
                    <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : l.id)} className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-[15px] font-medium text-white">{l.name}</span>
                      <span className="block truncate text-xs text-neutral-500">
                        {[l.rating && l.reviews ? `${l.rating.toFixed(1)} from ${l.reviews.toLocaleString("en-US")} reviews` : "", l.why, l.called ? "called" : ""].filter(Boolean).join(" · ") || "Open for more"}
                      </span>
                    </button>
                    {l.phone ? (
                      <a href={`tel:${l.phone.replace(/[^0-9+]/g, "")}`} className="shrink-0 border border-red-800 px-3 py-2 text-sm font-semibold tabular-nums text-white">
                        {l.phone}
                      </a>
                    ) : (
                      <span className="shrink-0 text-xs text-neutral-600">no number</span>
                    )}
                  </div>
                  {on && (
                    <div className="flex flex-col gap-3 border-t border-white/[0.08] px-4 py-3">
                      {l.website && <p className="truncate text-sm text-neutral-400">{l.website.replace(/^https?:\/\//, "")}</p>}
                      {l.fromMaps && <p className="text-xs text-neutral-600">Name, number and rating as Google Maps shows them now.</p>}
                      <div className="flex flex-wrap gap-x-5 gap-y-2">
                        <button type="button" disabled={busy} onClick={() => void act({ action: "talked", id: l.id })} className={`${quiet} text-white`}>
                          We talked
                        </button>
                        <button type="button" disabled={busy} onClick={() => void act({ action: "called", id: l.id })} className={quiet}>
                          No answer
                        </button>
                        <button type="button" disabled={busy} onClick={() => void act({ action: "lost", id: l.id })} className={quiet}>
                          Not interested
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title={`Drafts · ${ready.length} ready${data.drafts.length > ready.length ? ` · ${data.drafts.length - ready.length} held` : ""}`} flush>
        {data.drafts.length === 0 ? (
          <Empty>No draft is waiting. One is written only when a business's site shows something worth writing about.</Empty>
        ) : (
          <ul className="divide-y divide-white/[0.08]">
            {data.drafts.map((d) => {
              const on = open === d.id;
              return (
                <li key={d.id}>
                  <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : d.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium text-white">{d.name}</span>
                      <span className="block truncate text-xs text-neutral-500">{d.held ? `Held: ${d.held}` : d.subject}</span>
                    </span>
                    <Glyph name="arrow" size={12} className={`text-neutral-500 transition-transform ${on ? "rotate-90" : ""}`} />
                  </button>
                  {on && (
                    <div className="flex flex-col gap-3 border-t border-white/[0.08] px-4 py-3">
                      <p className="text-xs text-neutral-500">
                        To {d.to}
                        {d.why ? ` · found on their site: ${d.why}` : ""}
                      </p>
                      <p className="text-sm font-semibold text-white">{d.subject}</p>
                      <p className="whitespace-pre-wrap text-sm leading-relaxed text-neutral-200">{d.body}</p>
                      <button type="button" disabled={busy} onClick={() => void act({ action: "drop", id: d.id })} className={`${quiet} self-start`}>
                        Drop this one
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {data.sent.length > 0 && (
        <Card title={`Went out today · ${data.sent.length} of ${data.cap}`} flush>
          <ul className="divide-y divide-white/[0.08]">
            {data.sent.map((s) => (
              <li key={s.id} className="flex items-baseline justify-between gap-3 px-4 py-3 text-sm">
                <span className="min-w-0 truncate text-neutral-200">{s.name}</span>
                <span className="shrink-0 tabular-nums text-neutral-500">{when(s.at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
