/**
 * Money: the wallet (what is in the Stripe balance), what came in this month against last, the invoices still
 * unpaid, the latest card payments and the latest payouts to the bank.
 */

"use client";

import { useMemo } from "react";
import { Card, Empty, Glyph, Stat, daysAgo, label, localDay, money, when } from "./kit";
import { amount, madeAt, type Data } from "./data";

/**
 * Cents as dollars and cents, "$1,625.00".
 * @param cents The amount.
 */
const exact = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The Money section.
 * @param data Everything read from the database and Stripe.
 */
export function Money({ data }: { data: Data }) {
  const { invoices, wallet } = data;
  // Only invoices raised to a client count as owed, as on the Dashboard. The old ones with no client behind them were tests and are left out.
  const unpaid = useMemo(() => invoices.filter((i) => i.status !== "paid" && i.client_account_id).sort((a, b) => (madeAt(a)?.getTime() ?? 0) - (madeAt(b)?.getTime() ?? 0)), [invoices]);
  const paid = useMemo(() => invoices.filter((i) => i.status === "paid").sort((a, b) => (b.paid_at ?? "").localeCompare(a.paid_at ?? "")), [invoices]);
  const owed = unpaid.reduce((a, i) => a + amount(i), 0);
  const month = localDay(new Date()).slice(0, 7);
  const paidThisMonth = paid.filter((i) => (i.paid_at ?? "").startsWith(month)).reduce((a, i) => a + amount(i), 0);
  const on = wallet?.connected === true;
  const thisMonth = (wallet?.monthCents ?? 0) / 100;
  const lastMonth = (wallet?.lastMonthCents ?? 0) / 100;
  const most = Math.max(thisMonth, lastMonth, 1);

  return (
    <div className="grid grid-cols-2 gap-3 p-3 lg:grid-cols-12 lg:gap-4 lg:p-6">
      <section className="col-span-2 border border-neutral-800 bg-neutral-950 lg:col-span-5">
        <div className="border-b border-neutral-900 px-4 py-4">
          <p className={label}>Wallet</p>
          <p className="mt-2 text-5xl font-semibold tracking-tight text-white">{on ? exact(wallet.availableCents ?? 0) : <span className="text-neutral-700">--</span>}</p>
          <p className="mt-2 text-sm leading-snug text-neutral-500">{!wallet ? "Asking Stripe." : on ? "In your Stripe balance, ready to be paid out to the bank." : (wallet.error ?? "Stripe is not connected on the site, so there is no balance to show. Set STRIPE_SECRET_KEY on Vercel.")}</p>
        </div>
        <div className="grid grid-cols-2 divide-x divide-neutral-900">
          <div className="px-4 py-3">
            <p className={label}>On its way</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-neutral-300">{on ? exact(wallet.pendingCents ?? 0) : "--"}</p>
          </div>
          <div className="px-4 py-3">
            <p className={label}>Next payout</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-neutral-300">{on && wallet.payouts?.find((p) => p.status === "pending" || p.status === "in_transit") ? exact(wallet.payouts.find((p) => p.status === "pending" || p.status === "in_transit")!.amountCents) : "None due"}</p>
          </div>
        </div>
      </section>

      <Card title="Card payments through Stripe" className="col-span-2 lg:col-span-7">
        {!on ? (
          <p className="text-sm text-neutral-500">{!wallet ? "Asking Stripe." : "Shown once Stripe is connected."}</p>
        ) : (
          <div className="flex flex-col gap-4">
            {[
              { name: "This month", value: thisMonth, tone: "bg-red-700", note: `${wallet.monthCount ?? 0} ${wallet.monthCount === 1 ? "payment" : "payments"}` },
              { name: "Last month", value: lastMonth, tone: "bg-neutral-700", note: "" },
            ].map((row) => (
              <div key={row.name}>
                <div className="flex items-baseline justify-between">
                  <span className="text-sm text-neutral-300">{row.name}</span>
                  <span className="text-xl font-semibold tabular-nums text-white">{money(row.value)}</span>
                </div>
                <div className="mt-2 h-2 bg-neutral-900">
                  <div className={`h-full ${row.tone}`} style={{ width: `${(row.value / most) * 100}%` }} />
                </div>
                {row.note && <p className="mt-1.5 text-xs text-neutral-500">{row.note}</p>}
              </div>
            ))}
            <p className="text-xs leading-snug text-neutral-500">
              After refunds, before Stripe's fees. Months are counted in UTC.{wallet.partial ? " A month had more than 100 payments, so its total is of the latest 100." : ""}
            </p>
          </div>
        )}
      </Card>

      <div className="col-span-2 grid grid-cols-2 gap-3 lg:col-span-12 lg:grid-cols-4 lg:gap-4">
        <Stat name="Owed to you" value={owed} format={money} tone={owed > 0 ? "warn" : "quiet"} sub={`${unpaid.length} unpaid ${unpaid.length === 1 ? "invoice" : "invoices"}`} />
        <Stat name="Paid this month" value={paidThisMonth} format={money} sub="Invoices marked paid" />
        <Stat name="Paid, all time" value={paid.reduce((a, i) => a + amount(i), 0)} format={money} sub={`${paid.length} ${paid.length === 1 ? "invoice" : "invoices"}`} />
        <Stat name="Oldest unpaid" value={unpaid.length && madeAt(unpaid[0]) ? daysAgo(madeAt(unpaid[0])!) : 0} format={(n) => `${Math.round(n)} d`} tone={unpaid.length ? undefined : "quiet"} sub={unpaid.length ? `#${unpaid[0].invoice_id} to ${unpaid[0].client_name ?? "a client"}` : "Nothing unpaid"} />
      </div>

      <Card title="Unpaid invoices" flush className="col-span-2 lg:col-span-6">
        {unpaid.length === 0 ? (
          <Empty>Every invoice is paid.</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {unpaid.map((i) => {
              const made = madeAt(i);
              return (
                <li key={i.invoice_id} className="flex items-center gap-3 px-4 py-3">
                  <Glyph name="clock" className="text-amber-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-white">{i.client_name ?? "Client"}</span>
                    <span className="block truncate text-xs text-neutral-500">
                      #{i.invoice_id}
                      {made ? ` · sent ${daysAgo(made) === 0 ? "today" : `${daysAgo(made)} d ago`}` : ""}
                      {i.reminder_count ? ` · reminded ${i.reminder_count}x` : " · not reminded yet"}
                    </span>
                  </span>
                  <span className="text-sm tabular-nums text-amber-400">{money(amount(i))}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="Latest card payments" flush className="col-span-2 lg:col-span-6">
        {!on || !wallet.payments?.length ? (
          <Empty>{!wallet ? "Asking Stripe." : on ? "No card payments this month or last." : "Shown once Stripe is connected."}</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {wallet.payments.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                <Glyph name="check" className="text-neutral-500" />
                <span className="min-w-0 flex-1 truncate text-sm text-white">{p.from}</span>
                <span className="shrink-0 text-xs text-neutral-500">{when(p.at)}</span>
                <span className="shrink-0 text-sm tabular-nums text-white">{exact(p.amountCents)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Paid invoices" flush className="col-span-2 lg:col-span-6">
        {paid.length === 0 ? (
          <Empty>No invoice has been paid yet.</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {paid.slice(0, 8).map((i) => (
              <li key={i.invoice_id} className="flex items-center gap-3 px-4 py-3">
                <Glyph name="check" className="text-neutral-500" />
                <span className="min-w-0 flex-1 truncate text-sm text-white">
                  {i.client_name ?? "Client"} <span className="text-neutral-500">#{i.invoice_id}</span>
                </span>
                <span className="shrink-0 text-xs text-neutral-500">{i.paid_at ? when(i.paid_at) : ""}</span>
                <span className="shrink-0 text-sm tabular-nums text-neutral-300">{money(amount(i))}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Payouts to the bank" flush className="col-span-2 lg:col-span-6">
        {!on || !wallet.payouts?.length ? (
          <Empty>{!wallet ? "Asking Stripe." : on ? "No payouts yet." : "Shown once Stripe is connected."}</Empty>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {wallet.payouts.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                <Glyph name={p.status === "paid" ? "check" : p.status === "failed" || p.status === "canceled" ? "alert" : "clock"} className={p.status === "failed" || p.status === "canceled" ? "text-red-500" : "text-neutral-500"} />
                <span className="min-w-0 flex-1 truncate text-sm capitalize text-white">{p.status.replace(/_/g, " ")}</span>
                <span className="shrink-0 text-xs text-neutral-500">{new Date(p.arrives).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                <span className="shrink-0 text-sm tabular-nums text-white">{exact(p.amountCents)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
