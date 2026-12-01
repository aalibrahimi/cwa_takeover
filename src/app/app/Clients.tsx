/**
 * Clients: each one as a card with what they owe, what they have paid, the time put in this month, what has
 * not been billed yet and whether automatic billing is on. A card opens in place to show its invoices and
 * its contact.
 */

"use client";

import { useMemo, useState } from "react";
import { Card, Empty, Glyph, Stat, daysAgo, hours, label, money } from "./kit";
import { amount, madeAt, sumsFor, type Client, type ClientSums, type Data } from "./data";

/**
 * How often a client is billed, in a word.
 * @param cadence The stored cadence.
 */
const every = (cadence?: string | null) => (cadence === "biweekly" ? "every two weeks" : cadence === "monthly" ? "monthly" : "weekly");

/**
 * One figure inside a client's card.
 * @param name The label.
 * @param value The figure, already written out.
 * @param tone "warn" for amber, "quiet" for grey.
 */
function Figure({ name, value, tone }: { name: string; value: string; tone?: "warn" | "quiet" }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <p className={label}>{name}</p>
      <p className={`mt-1 truncate text-lg font-semibold tabular-nums ${tone === "warn" ? "text-amber-400" : tone === "quiet" ? "text-neutral-500" : "text-white"}`}>{value}</p>
    </div>
  );
}

/**
 * One client.
 * @param client The client.
 * @param sums Their money and time.
 * @param twin True when another client has the same name, so the contact is shown beside it to tell them apart.
 */
function ClientCard({ client, sums, twin }: { client: Client; sums: ClientSums; twin: boolean }) {
  const [open, setOpen] = useState(false);
  const budget = client.monthly_hours_budget ? client.monthly_hours_budget * 60 : 0;
  const used = budget ? Math.min(1, sums.monthMinutes / budget) : 0;
  const who = client.contact_name?.trim() || client.contact_email?.trim() || "";
  return (
    <section className="border border-neutral-800 bg-neutral-950">
      <header className="flex items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold tracking-tight text-white">{client.name}</h2>
          <p className="mt-0.5 truncate text-xs text-neutral-500">
            <span className="capitalize">{client.status}</span>
            {who ? ` · ${who}` : twin ? " · no contact set" : ""}
            {client.hourly_rate_cents ? ` · $${(client.hourly_rate_cents / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })} an hour` : ""}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 pt-1 text-xs text-neutral-400" title={client.auto_billing ? "Automatic billing is on" : "Automatic billing is off"}>
          <Glyph name={client.auto_billing ? "repeat" : "dot"} className={client.auto_billing ? "text-white" : "text-neutral-700"} />
          {client.auto_billing ? `Billed ${every(client.billing_cadence)}` : "Billed by hand"}
        </span>
      </header>

      <div className="mt-3 grid grid-cols-2 divide-x divide-y divide-neutral-900 border-y border-neutral-900 sm:grid-cols-4 sm:divide-y-0">
        <Figure name="Owed" value={sums.owed > 0 ? money(sums.owed) : "Nothing"} tone={sums.owed > 0 ? "warn" : "quiet"} />
        <Figure name="Paid" value={money(sums.paid)} tone={sums.paid > 0 ? undefined : "quiet"} />
        <Figure name="This month" value={hours(sums.monthMinutes)} tone={sums.monthMinutes > 0 ? undefined : "quiet"} />
        <Figure name="Not billed yet" value={sums.unbilledMinutes > 0 ? (sums.unbilledValue !== null ? money(sums.unbilledValue) : hours(sums.unbilledMinutes)) : "Nothing"} tone={sums.unbilledMinutes > 0 ? undefined : "quiet"} />
      </div>

      {budget > 0 && (
        <div className="px-4 pt-3">
          <div className="flex items-baseline justify-between text-xs text-neutral-500">
            <span>
              {hours(sums.monthMinutes)} of {client.monthly_hours_budget} h this month
            </span>
            <span className={used >= 1 ? "text-amber-400" : ""}>{Math.round((sums.monthMinutes / budget) * 100)}%</span>
          </div>
          <div className="mt-1.5 h-1 bg-neutral-900" role="img" aria-label={`${Math.round((sums.monthMinutes / budget) * 100)} percent of this month's hours used`}>
            <div className={used >= 1 ? "h-full bg-amber-400" : "h-full bg-red-700"} style={{ width: `${used * 100}%` }} />
          </div>
        </div>
      )}

      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between px-4 py-3 text-left text-sm text-neutral-400 hover:text-white">
        <span>
          {sums.lastInvoice ? `Last invoice #${sums.lastInvoice.invoice_id}, ${sums.lastInvoice.status === "paid" ? "paid" : "unpaid"}${madeAt(sums.lastInvoice) ? `, ${daysAgo(madeAt(sums.lastInvoice)!)} d ago` : ""}` : "No invoices yet"}
        </span>
        <Glyph name="arrow" size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
      </button>

      {open && (
        <div className="border-t border-neutral-900">
          {sums.unbilledMinutes > 0 && (
            <p className="border-b border-neutral-900 px-4 py-3 text-sm leading-snug text-neutral-300">
              {hours(sums.unbilledMinutes)} of billable time is not on an invoice yet. {client.auto_billing ? "It goes out with the next automatic invoice." : "Raise an invoice for it from the desktop app."}
            </p>
          )}
          <ClientInvoices sums={sums} clientId={client.id} />
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-neutral-900 px-4 py-3 text-sm">
            <dt className="text-neutral-500">Contact</dt>
            <dd className="truncate text-neutral-200">{client.contact_name?.trim() || "Not set"}</dd>
            <dt className="text-neutral-500">Email</dt>
            <dd className="truncate">
              {client.contact_email ? (
                <a href={`mailto:${client.contact_email}`} className="text-neutral-200 underline underline-offset-4">
                  {client.contact_email}
                </a>
              ) : (
                <span className="text-neutral-200">Not set</span>
              )}
            </dd>
            <dt className="text-neutral-500">Reminders</dt>
            <dd className="text-neutral-200">{client.auto_reminders ? "Unpaid invoices are chased automatically" : "Off"}</dd>
          </dl>
        </div>
      )}
    </section>
  );
}

/**
 * The invoices inside an open client card: the unpaid ones first, then the latest paid ones.
 * @param sums The client's money, which carries the unpaid invoices and the last one.
 * @param clientId The client, used only to key the list.
 */
function ClientInvoices({ sums, clientId }: { sums: ClientSums; clientId: string }) {
  if (!sums.lastInvoice) return <Empty>No invoice has been raised for this client.</Empty>;
  const rows = sums.unpaid.length ? sums.unpaid : [sums.lastInvoice];
  return (
    <ul className="divide-y divide-neutral-900">
      {rows.slice(0, 6).map((i) => {
        const made = madeAt(i);
        const paid = i.status === "paid";
        return (
          <li key={`${clientId}-${i.invoice_id}`} className="flex items-center gap-3 px-4 py-2.5">
            <Glyph name={paid ? "check" : "clock"} className={paid ? "text-neutral-500" : "text-amber-400"} />
            <span className="min-w-0 flex-1 truncate text-sm text-neutral-200">
              #{i.invoice_id} {i.invoice_title ?? ""}
            </span>
            <span className="shrink-0 text-xs text-neutral-500">
              {made ? made.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}
              {i.reminder_count ? ` · reminded ${i.reminder_count}x` : ""}
            </span>
            <span className={`shrink-0 text-sm tabular-nums ${paid ? "text-neutral-400" : "text-amber-400"}`}>{money(amount(i))}</span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The Clients section.
 * @param data Everything read from the database.
 */
export function Clients({ data }: { data: Data }) {
  const rows = useMemo(() => data.clients.map((c) => ({ client: c, sums: sumsFor(c, data.invoices, data.entries) })).sort((a, b) => b.sums.owed - a.sums.owed || b.sums.unbilledMinutes - a.sums.unbilledMinutes || b.sums.paid - a.sums.paid), [data.clients, data.invoices, data.entries]);
  const total = (pick: (s: ClientSums) => number) => rows.reduce((a, r) => a + pick(r.sums), 0);
  const names = data.clients.map((c) => c.name.trim().toLowerCase());
  const unbilledValue = total((s) => s.unbilledValue ?? 0);
  return (
    <div className="flex flex-col gap-3 p-3 lg:gap-4 lg:p-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <Stat name="Owed to you" value={total((s) => s.owed)} format={money} tone={total((s) => s.owed) > 0 ? "warn" : "quiet"} sub={`${total((s) => s.unpaid.length)} unpaid`} />
        <Stat name="Paid, all time" value={total((s) => s.paid)} format={money} />
        <Stat name="Not billed yet" value={unbilledValue} format={money} sub={`${hours(total((s) => s.unbilledMinutes))} of billable time`} />
        <Stat name="Clients" value={rows.length} sub={`${rows.filter((r) => r.client.auto_billing).length} billed automatically`} />
      </div>
      {rows.length === 0 ? (
        <Card flush>
          <Empty>No clients yet. Add one from the desktop app.</Empty>
        </Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2 lg:items-start lg:gap-4">
          {rows.map((r) => (
            <ClientCard key={r.client.id} client={r.client} sums={r.sums} twin={names.filter((n) => n === r.client.name.trim().toLowerCase()).length > 1} />
          ))}
        </div>
      )}
    </div>
  );
}
