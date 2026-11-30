/**
 * Making the Stripe payment link for an invoice. Used by POST /api/stripe/payment-link (the desktop app asking)
 * and by the weekly billing job (the site billing on its own). One function, so both make the same link.
 */

import { CURRENCY, INVOICE_COLUMNS, UpstreamError, amountCents, db, stripe, type InvoiceRow } from "./shared";

/** Stripe will not charge less than this in USD. */
export const MIN_CENTS = 50;

/** What asking for a link comes back with: the link, or why there is none and the HTTP status that fits. */
export type PaymentLinkOutcome =
  | { ok: true; url: string; id: string; amountCents: number; reused: boolean }
  | { ok: false; status: 400 | 404 | 409 | 500 | 502; error: string; providerCode?: string };

/**
 * Makes, or returns, the payment link for one invoice.
 *   1. Reads the invoice. Refuses a paid invoice (409) and one for less than 50 cents (400, Stripe's minimum).
 *   2. If the invoice already has a link for the same amount, returns it (reused). Nothing new is made.
 *   3. Otherwise creates a one-off Stripe price and a payment link that can be paid once, tagged with the
 *      invoice number so the webhook can find the invoice. An older link for a different amount is switched off.
 *   4. Saves the link's id, address and amount on the invoice row.
 * @param invoiceId The invoice's number.
 */
export async function ensurePaymentLink(invoiceId: number): Promise<PaymentLinkOutcome> {
  try {
    const [invoice] = await db<InvoiceRow>("GET", `invoices?invoice_id=eq.${invoiceId}&select=${INVOICE_COLUMNS}`);
    if (!invoice) return { ok: false, status: 404, error: `There is no invoice #${invoiceId}.` };
    if (invoice.status === "paid") return { ok: false, status: 409, error: `Invoice #${invoiceId} is already paid.` };

    const cents = amountCents(invoice);
    if (cents < MIN_CENTS) return { ok: false, status: 400, error: `Invoice #${invoiceId} is for less than $0.50, which Stripe cannot charge.` };

    // Same amount as the link it already has: hand that one back.
    if (invoice.payment_link_url && invoice.payment_link_id && invoice.payment_link_amount_cents === cents) {
      return { ok: true, url: invoice.payment_link_url, id: invoice.payment_link_id, amountCents: cents, reused: true };
    }

    const label = `Invoice #${invoiceId}${invoice.invoice_title ? `: ${invoice.invoice_title}` : ""}`.slice(0, 240);
    // The keys carry the invoice and the amount, so a retried request gets the same price and link back instead of a second pair.
    const price = await stripe<{ id: string }>("POST", "/prices", { currency: CURRENCY, unit_amount: String(cents), "product_data[name]": label }, `takeover-invoice-${invoiceId}-${cents}-price`);
    const link = await stripe<{ id: string; url: string }>(
      "POST",
      "/payment_links",
      {
        "line_items[0][price]": price.id,
        "line_items[0][quantity]": "1",
        // Copied by Stripe onto the checkout session, which is what the webhook receives.
        "metadata[invoice_id]": String(invoiceId),
        "metadata[source]": "takeover",
        "payment_intent_data[metadata][invoice_id]": String(invoiceId),
        "payment_intent_data[description]": label,
        // An invoice is paid once.
        "restrictions[completed_sessions][limit]": "1",
        "after_completion[type]": "hosted_confirmation",
        "after_completion[hosted_confirmation][custom_message]": `Thank you. Invoice #${invoiceId} is paid.`,
      },
      `takeover-invoice-${invoiceId}-${cents}-link`,
    );

    // The amount changed since the old link was made: nobody should be able to pay the old amount.
    if (invoice.payment_link_id && invoice.payment_link_id !== link.id) {
      await stripe("POST", `/payment_links/${invoice.payment_link_id}`, { active: "false" }).catch((e) => console.error("[payment-link] could not switch off the old link", invoice.payment_link_id, e));
    }

    const saved = await db("PATCH", `invoices?invoice_id=eq.${invoiceId}`, { payment_link_id: link.id, payment_link_url: link.url, payment_link_amount_cents: cents });
    if (!saved.length) return { ok: false, status: 502, error: "The link was made but could not be saved on the invoice.", providerCode: "no row updated" };

    return { ok: true, url: link.url, id: link.id, amountCents: cents, reused: false };
  } catch (e) {
    if (e instanceof UpstreamError) {
      // A missing column means the migration has not been run. Say which one.
      const hint = e.system === "supabase" && /payment_link/.test(e.message) ? " Run migrations/invoices_payment_link.sql in Supabase." : "";
      return { ok: false, status: 502, error: `${e.system === "stripe" ? "Stripe" : "The database"} refused the request.${hint}`, providerCode: e.message };
    }
    return { ok: false, status: 500, error: e instanceof Error ? e.message : "The payment link could not be made." };
  }
}
