/**
 * /c/[token]: a client's own page.
 *
 * A private, read-only page a client can open from a link: what they have been invoiced, what is paid and
 * what is still to pay (with the pay button), and the work done for them lately. It saves them digging
 * through emails, and saves the studio answering "which invoice was that?".
 *
 * Security: the link is the key. `token` is a long random value kept on the client's row
 * (client_accounts.portal_token) and made in the Takeover desktop app by the CEO or COO. Making a new link,
 * or clearing it, switches the old one off at once. The page is rendered on the server with the service-role
 * key and only ever reads rows for the one client the token belongs to:
 *   · invoices linked to that client (never matched by email, so nobody else's can appear)
 *   · that client's billable time entries from the last 60 days, used only as material for a short written
 *     account of the work (src/lib/clientWords.ts). The entries themselves are never shown: no commit
 *     messages, no repository names and no day-by-day list reach the client.
 * It shows no hourly cost, no internal notes, no other client, and nothing can be changed from it. Search
 * engines are told not to index it.
 *
 * The account is written by Axon and kept for a week per set of entries, so opening the page does not ask
 * Axon again unless the work has changed. If Axon cannot write it, the page shows the notes a person typed.
 *
 * Needs in the database: migrations/clients_hub_09.sql (in the desktop repo).
 */

import { createHash } from "node:crypto";
import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { clientAccount, fallbackAccount } from "../../../lib/clientWords";
import { amountCents, db } from "../../api/stripe/shared";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your account · CodeWithAli", robots: { index: false, follow: false } };

interface InvoiceRow {
  invoice_id: number;
  invoice_title: string | null;
  status: string;
  subtotal: number | string | null;
  outcome: number | string | null;
  creation_date: number | string;
  payment_link_url: string | null;
}

/**
 * Cents as dollars with two decimals.
 * @param cents The amount in cents.
 */
const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/**
 * A stored time as a day in words.
 * @param value Epoch milliseconds, or a YYYY-MM-DD day.
 */
const day = (value: number | string) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(Number(value))).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });

/**
 * The written account of a client's recent work. Axon's version is kept for a week for each distinct set of
 * entries. A fallback is never kept, so the next visit asks Axon again.
 * @param clientId The client, part of what the kept copy is filed under.
 * @param clientName The client's name.
 * @param descriptions The descriptions of the entries from the last 60 days.
 * @returns The paragraphs to show. Never empty.
 */
async function accountOf(clientId: string, clientName: string, descriptions: (string | null)[]): Promise<string[]> {
  const print = createHash("sha256").update(JSON.stringify(descriptions)).digest("hex").slice(0, 20);
  try {
    return await unstable_cache(
      async () => {
        const account = await clientAccount(clientName, descriptions, "page");
        // Thrown so that it is not kept: only an account Axon wrote is worth a week.
        if (!account.written) throw new Error("no written account");
        return account.paragraphs;
      },
      ["client-account", clientId, print],
      { revalidate: 7 * 86_400 },
    )();
  } catch {
    return fallbackAccount(descriptions);
  }
}

/** Shown for a link that is wrong, old or switched off. It says nothing about why. */
function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-6">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">CodeWithAli</p>
      <h1 className="mt-3 text-3xl font-semibold text-white">This link is not active.</h1>
      <p className="mt-3 text-neutral-400">It may have been replaced by a newer one. Ask us for the current link at unfold@codewithali.com.</p>
    </main>
  );
}

export default async function ClientPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) return <NotFound />;

  let client: { id: string; name: string; contact_name: string | null } | undefined;
  let invoices: InvoiceRow[] = [];
  let work: { description: string | null }[] = [];
  try {
    [client] = await db<{ id: string; name: string; contact_name: string | null }>("GET", `client_accounts?portal_token=eq.${token}&select=id,name,contact_name&limit=1`);
    if (!client) return <NotFound />;
    const since = new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10);
    [invoices, work] = await Promise.all([
      db<InvoiceRow>("GET", `invoices?client_account_id=eq.${client.id}&select=invoice_id,invoice_title,status,subtotal,outcome,creation_date,payment_link_url&order=creation_date.desc&limit=50`),
      db<{ description: string | null }>("GET", `time_entries?client_id=eq.${client.id}&is_billable=is.true&date=gte.${since}&select=description&order=date.desc&limit=80`),
    ]);
  } catch (e) {
    console.error("[client page] could not be read", e);
    return <NotFound />;
  }

  const account = work.length ? await accountOf(client.id, client.name, work.map((w) => w.description)) : [];
  const owed = invoices.filter((i) => i.status !== "paid");
  const paid = invoices.filter((i) => i.status === "paid");
  const owedCents = owed.reduce((a, i) => a + amountCents(i), 0);
  const paidCents = paid.reduce((a, i) => a + amountCents(i), 0);

  return (
    <main className="mx-auto max-w-3xl px-6 pb-20 pt-14">
      <header className="border-b border-neutral-800 pb-8">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-neutral-400">
          <span aria-hidden className="inline-block h-2.5 w-2.5 bg-red-700" />
          CodeWithAli
        </p>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight text-white">{client.name}</h1>
        <p className="mt-2 text-neutral-400">{client.contact_name ? `Hello ${client.contact_name.split(" ")[0]}. ` : ""}Your invoices and the work we have done for you, in one place.</p>
      </header>

      <section aria-label="Summary" className="grid grid-cols-2 border-b border-neutral-800">
        <div className="py-7 pr-6">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">To pay</p>
          <p className={`mt-2 text-4xl font-semibold tabular-nums ${owedCents > 0 ? "text-white" : "text-neutral-500"}`}>{money(owedCents)}</p>
          <p className="mt-1 text-sm text-neutral-500">{owed.length === 0 ? "Nothing is owed" : `${owed.length} ${owed.length === 1 ? "invoice" : "invoices"}, due on receipt`}</p>
        </div>
        <div className="border-l border-neutral-800 py-7 pl-6">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">Paid</p>
          <p className="mt-2 text-4xl font-semibold tabular-nums text-neutral-300">{money(paidCents)}</p>
          <p className="mt-1 text-sm text-neutral-500">{paid.length === 0 ? "No payments yet" : `${paid.length} ${paid.length === 1 ? "invoice" : "invoices"}`}</p>
        </div>
      </section>

      <section aria-label="Invoices" className="pt-10">
        <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">Invoices</h2>
        {invoices.length === 0 ? (
          <p className="mt-4 text-neutral-400">No invoices yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-neutral-800 border-y border-neutral-800">
            {invoices.map((i) => (
              <li key={i.invoice_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
                <span className="w-14 shrink-0 text-sm tabular-nums text-neutral-500">#{i.invoice_id}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-white">{i.invoice_title || "Invoice"}</span>
                  <span className="block text-sm text-neutral-500">{day(i.creation_date)}</span>
                </span>
                <span className="text-right tabular-nums text-white">{money(amountCents(i))}</span>
                {i.status === "paid" ? (
                  <span className="w-24 text-right text-sm text-neutral-500">Paid</span>
                ) : i.payment_link_url ? (
                  <a href={i.payment_link_url} className="w-24 bg-red-700 px-3 py-2 text-center text-sm font-semibold text-white transition-colors hover:bg-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                    Pay now
                  </a>
                ) : (
                  <span className="w-24 text-right text-sm text-amber-400">To pay</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Recent work" className="pt-12">
        <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">What we have been working on</h2>
        {account.length === 0 ? (
          <p className="mt-4 text-neutral-400">Nothing in the last 60 days.</p>
        ) : (
          <div className="mt-4 flex flex-col gap-4 border-y border-neutral-800 py-6">
            {account.map((paragraph, n) => (
              <p key={n} className="max-w-2xl text-[17px] leading-relaxed text-neutral-200">
                {paragraph}
              </p>
            ))}
            <p className="text-sm text-neutral-500">Covering the last 60 days.</p>
          </div>
        )}
      </section>

      <footer className="mt-14 border-t border-neutral-800 pt-6 text-sm text-neutral-500">
        Questions? unfold@codewithali.com or +1 (408) 690 4009. Card payments are taken securely by Stripe.
      </footer>
    </main>
  );
}
