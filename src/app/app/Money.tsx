/**
 * Money: the two answers first (what is owed and by whom, what came in from invoices this month against last),
 * then the wallet (what is in the Stripe balance), card payments through Stripe and payouts to the bank.
 */

"use client";

import { useMemo, type ReactNode } from "react";
import { Card, CountUp, Empty, Glyph, label, money, when } from "./kit";
import { amount, madeAt, type Data, type Invoice } from "./data";
import { cameIn, cameInLine, daysBetween, owedLine, paidAt, payerOf, totalOf, unpaidInvoices } from "./moneyRules";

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
  const { invoices, clients, wallet } = data;
  // The same two rules the Dashboard reads, so its figures and these agree.
  const unpaid = useMemo(() => unpaidInvoices(invoices), [invoices]);
  const came = useMemo(() => cameIn(invoices), [invoices]);
  const owed = totalOf(unpaid);
  const now = new Date();
  // With nothing paid yet this month, last month's payments are listed under its name, so the tile is never an empty box.
  const listed = came.rows.length ? came.rows : came.lastRows;
  const on = wallet?.connected === true;
  const thisMonth = (wallet?.monthCents ?? 0) / 100;
  const lastMonth = (wallet?.lastMonthCents ?? 0) / 100;
  const most = Math.max(thisMonth, lastMonth, 1);

  return (
    <div className="grid grid-cols-2 gap-3 p-3 lg:grid-cols-12 lg:gap-4 lg:p-6">
      <Answer name="Owed to you" value={owed} tone={owed > 0 ? "text-amber-400" : "text-neutral-400"} line={owedLine(unpaid, clients, now)}>
        {unpaid.length > 0 && (
          <ul className="divide-y divide-neutral-900">
            {unpaid.map((i) => {
              const made = madeAt(i);
              const days = made ? daysBetween(made, now) : null;
              return (
                <li key={i.invoice_id} className="flex items-center gap-3 px-4 py-3">
                  <Glyph name="clock" className="text-amber-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-white">{payerOf(i, clients)}</span>
                    <span className="block truncate text-xs text-neutral-400">
                      #{i.invoice_id}
                      {days === null ? "" : ` · sent ${days === 0 ? "today" : `${days} d ago`}`}
                      {i.reminder_count ? ` · reminded ${i.reminder_count}x` : " · not reminded yet"}
                    </span>
                  </span>
                  <span className="text-sm tabular-nums text-white">{money(amount(i))}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Answer>

      <Answer name={`Came in, ${came.monthName}`} value={came.total} tone={came.total > 0 ? "text-emerald-400" : "text-neutral-400"} line={cameInLine(came)} foot={came.allCount ? `${money(came.allTotal)} paid in all, from ${came.allCount} ${came.allCount === 1 ? "invoice" : "invoices"}` : undefined}>
        {listed.length > 0 && (
          <>
            {came.rows.length === 0 && <p className={`${label} px-4 pt-3`}>{came.lastName}</p>}
            <ul className="divide-y divide-neutral-900">
              {listed.slice(0, 8).map((i) => (
                <PaidRow key={i.invoice_id} invoice={i} who={payerOf(i, clients)} />
              ))}
            </ul>
            {listed.length > 8 && <p className="px-4 py-3 text-xs text-neutral-400">And {listed.length - 8} more.</p>}
          </>
        )}
      </Answer>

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

/**
 * One of the page's two answers: a figure, the sentence that explains it, and the rows that make it up.
 * @param name The small label above the figure.
 * @param value The figure, in dollars.
 * @param tone The figure's text colour.
 * @param line The sentence under the figure.
 * @param foot A last quiet line under the rows.
 * @param children The rows.
 */
function Answer({ name, value, tone, line, foot, children }: { name: string; value: number; tone: string; line: string; foot?: string; children?: ReactNode }) {
  return (
    <section className="col-span-2 flex min-w-0 flex-col border border-neutral-800 bg-neutral-950 lg:col-span-6">
      <div className="border-b border-neutral-900 px-4 py-4">
        <p className={label}>{name}</p>
        <p className={`mt-2 text-5xl font-semibold tracking-tight ${tone}`}>
          <CountUp value={value} format={money} />
        </p>
        <p className="mt-2 text-sm leading-snug text-neutral-300">{line}</p>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
      {foot && <p className="border-t border-neutral-900 px-4 py-3 text-xs text-neutral-400">{foot}</p>}
    </section>
  );
}

/**
 * A paid invoice: who paid, which invoice, when and how much.
 * @param invoice The invoice.
 * @param who The client it went to, by name.
 */
function PaidRow({ invoice, who }: { invoice: Invoice; who: string }) {
  const at = paidAt(invoice);
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <Glyph name="check" className="text-emerald-400" />
      <span className="min-w-0 flex-1 truncate text-sm text-white">
        {who} <span className="text-neutral-400">#{invoice.invoice_id}</span>
      </span>
      <span className="shrink-0 text-xs text-neutral-400">{at ? when(at.getTime()) : ""}</span>
      <span className="shrink-0 text-sm tabular-nums text-white">{money(amount(invoice))}</span>
    </li>
  );
}
