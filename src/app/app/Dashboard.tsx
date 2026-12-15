/**
 * The dashboard: the first thing the app shows. The clock, four figures, what waits on a yes (Approvals.tsx, drawn
 * only when something waits), what needs a founder today, their tasks, the
 * invoices still unpaid, the hours of the last two weeks and the latest updates. Every row goes to the place
 * that has the rest.
 */

"use client";

import { useMemo } from "react";
import { Card, Empty, Glyph, Quiet, Stat, daysAgo, hours, label, localDay, money, when } from "./kit";
import { amount, byUrgency, daysCovered, dueAt, isMine, madeAt, placeOf, sumsFor, type Data, type Me } from "./data";
import { cameIn, payerOf, totalOf, unpaidInvoices } from "./moneyRules";
import { ApprovalsCard } from "./Approvals";
import { ClockCard } from "./Clock";
import { AddTask, TaskRow } from "./Tasks";
import { updateGlyph } from "./Updates";
import type { View } from "./page";

/** An unpaid invoice counts as late after this many days. */
const LATE_AFTER_DAYS = 14;

/**
 * The dashboard.
 * @param me The signed-in person.
 * @param data Everything read from the database and Stripe.
 * @param go Opens another section.
 */
export function Dashboard({ me, data, go }: { me: Me; data: Data; go: (view: View) => void }) {
  const { clients, invoices, entries, tasks, updates, wallet } = data;
  // The same two rules the Money page reads, so its figures and these agree.
  const unpaid = useMemo(() => unpaidInvoices(invoices), [invoices]);
  const owed = totalOf(unpaid);
  const paidThisMonth = useMemo(() => cameIn(invoices).total, [invoices]);
  const mine = useMemo(() => tasks.filter((t) => t.status !== "done" && isMine(t, me.username)).sort(byUrgency), [tasks, me.username]);
  const endOfToday = new Date(new Date().setHours(23, 59, 59, 999));
  const dueNow = mine.filter((t) => {
    const d = dueAt(t);
    return d !== null && d <= endOfToday;
  });

  // What needs a founder, most pressing first. Each line is built from real rows; none is shown when there is nothing.
  const needs = useMemo(() => {
    const out: { key: string; glyph: "alert" | "clock"; text: string; to: View }[] = [];
    for (const u of updates.filter((x) => x.kind === "billing_failed" && daysAgo(x.created_at) < 7).slice(0, 2)) out.push({ key: u.id, glyph: "alert", text: u.title, to: "updates" });
    for (const i of unpaid) {
      const made = madeAt(i);
      if (made && daysAgo(made) >= LATE_AFTER_DAYS) out.push({ key: `inv-${i.invoice_id}`, glyph: "clock", text: `Invoice #${i.invoice_id} to ${payerOf(i, clients)} has been unpaid for ${daysAgo(made)} days: ${money(amount(i))}`, to: "money" });
    }
    for (const c of clients) {
      const s = sumsFor(c, invoices, entries);
      if (s.unbilledMinutes >= 60) out.push({ key: `unbilled-${c.id}`, glyph: "clock", text: `${c.name}: ${hours(s.unbilledMinutes)} not billed yet${s.unbilledValue ? `, worth ${money(s.unbilledValue)}` : ""}${c.auto_billing ? ". Goes out with the next automatic invoice." : ""}`, to: "clients" });
    }
    if (dueNow.length) out.push({ key: "tasks", glyph: "clock", text: dueNow.length === 1 ? `1 of your tasks is due: ${dueNow[0].title}` : `${dueNow.length} of your tasks are due or late`, to: "tasks" });
    return out;
  }, [updates, unpaid, clients, invoices, entries, dueNow]);

  // Hours per day over the last fourteen days. A week logged in one entry is spread evenly over its days.
  const days = useMemo(() => {
    const list: { day: string; minutes: number }[] = [];
    for (let n = 13; n >= 0; n--) {
      const d = new Date();
      d.setDate(d.getDate() - n);
      list.push({ day: localDay(d), minutes: 0 });
    }
    for (const e of entries) {
      const covered = daysCovered(e);
      for (const day of covered) {
        const slot = list.find((x) => x.day === day);
        if (slot) slot.minutes += e.duration_minutes / covered.length;
      }
    }
    return list;
  }, [entries]);
  const most = Math.max(60, ...days.map((d) => d.minutes));
  const total = days.reduce((a, d) => a + d.minutes, 0);

  return (
    <div className="grid grid-cols-2 gap-3 p-3 lg:grid-cols-12 lg:gap-4 lg:p-6">
      <ClockCard me={me} className="col-span-2 lg:col-span-12" />
      <div className="col-span-2 grid grid-cols-2 gap-3 lg:col-span-12 lg:grid-cols-4 lg:gap-4">
        <Stat name="Owed to you" value={owed} format={money} tone={owed > 0 ? "warn" : "quiet"} sub={unpaid.length ? `${unpaid.length} unpaid ${unpaid.length === 1 ? "invoice" : "invoices"}` : "Nothing unpaid"} onClick={() => go("money")} />
        <Stat name="Paid this month" value={paidThisMonth} format={money} sub="From invoices marked paid" onClick={() => go("money")} />
        <Stat name="Wallet" value={wallet?.connected ? (wallet.availableCents ?? 0) / 100 : null} format={money} sub={!wallet ? "Asking Stripe" : wallet.connected ? `${money((wallet.pendingCents ?? 0) / 100)} on its way` : (wallet.error ?? "Stripe is not connected on the site")} onClick={() => go("money")} />
        <Stat name="Your open tasks" value={mine.length} sub={dueNow.length ? `${dueNow.length} due or late` : "None due today"} tone={dueNow.length ? "warn" : undefined} onClick={() => go("tasks")} />
      </div>

      <ApprovalsCard go={go} className="col-span-2 lg:col-span-12" />

      <Card title="Needs you" flush className="col-span-2 lg:col-span-7">
        {needs.length === 0 ? (
          <Empty>Nothing needs you right now.</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {needs.map((n) => (
              <li key={n.key}>
                <button type="button" onClick={() => go(n.to)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-neutral-900/60">
                  <Glyph name={n.glyph} className={`mt-0.5 ${n.glyph === "alert" ? "text-red-500" : "text-amber-400"}`} />
                  <span className="min-w-0 flex-1 text-sm leading-snug text-neutral-100">{n.text}</span>
                  <Glyph name="arrow" size={12} className="mt-1 text-neutral-600" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Unpaid invoices" flush className="col-span-2 lg:col-span-5" action={<Quiet onClick={() => go("money")}>Money</Quiet>}>
        {unpaid.length === 0 ? (
          <Empty>Every invoice is paid.</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {unpaid.slice(0, 5).map((i) => {
              const made = madeAt(i);
              return (
                <li key={i.invoice_id} className="flex items-center gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-white">{payerOf(i, clients)}</span>
                    <span className="block text-xs text-neutral-500">
                      #{i.invoice_id}
                      {made ? ` · ${daysAgo(made) === 0 ? "today" : `${daysAgo(made)} d ago`}` : ""}
                      {i.reminder_count ? ` · reminded ${i.reminder_count}x` : ""}
                    </span>
                  </span>
                  <span className="tabular-nums text-sm text-amber-400">{money(amount(i))}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="Your tasks" flush className="col-span-2 lg:col-span-6" action={<Quiet onClick={() => go("tasks")}>All tasks</Quiet>}>
        <div className="border-b border-neutral-900 p-3">
          <AddTask me={me} clients={clients} projects={data.projects} onAdded={data.reload} />
        </div>
        {mine.length === 0 ? (
          <Empty>No open tasks are on you.</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {mine.slice(0, 6).map((t) => (
              <TaskRow key={t.todo_id} task={t} me={me} onChanged={data.reload} place={placeOf(t, clients, data.projects)} />
            ))}
          </ul>
        )}
      </Card>

      <Card title="Latest" flush className="col-span-2 lg:col-span-6" action={<Quiet onClick={() => go("updates")}>All updates</Quiet>}>
        {updates.length === 0 ? (
          <Empty>Nothing yet. Invoices, payments, new clients and tasks given to you show here.</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {updates.slice(0, 6).map((u) => {
              const g = updateGlyph(u.kind);
              return (
                <li key={u.id} className="flex items-start gap-3 px-4 py-3">
                  <Glyph name={g.name} className={`mt-0.5 ${g.tone}`} />
                  <span className="min-w-0 flex-1 text-sm leading-snug text-neutral-100">{u.title}</span>
                  <span className="shrink-0 text-xs text-neutral-600">{when(u.created_at)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="Hours, last 14 days" className="col-span-2 lg:col-span-12" action={<span className="text-xs tabular-nums text-neutral-400">{hours(total)} in all</span>}>
        {total === 0 ? (
          <p className="text-sm text-neutral-500">No hours were logged against a client in the last two weeks.</p>
        ) : (
          <div className="flex h-28 items-end gap-1.5" role="img" aria-label={`Hours per day over the last 14 days, ${hours(total)} in all`}>
            {days.map((d) => (
              <div key={d.day} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1.5" title={`${d.day}: ${hours(d.minutes)}`}>
                <div className={d.minutes > 0 ? "bg-red-700" : "bg-neutral-900"} style={{ height: d.minutes > 0 ? `${Math.max(4, (d.minutes / most) * 100)}%` : "2px" }} />
                <span className={`${label} text-center !tracking-normal`}>{Number(d.day.slice(8))}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
