/**
 * widgets/money.ts. What Stripe holds for the business right now. Read only: this adapter asks for the
 * balance and nothing else.
 *
 * Env: STRIPE_SECRET_KEY, which the Stripe routes already use.
 */
import { stripe } from "../../app/api/stripe/shared";
import { unread, usd, type Adapter, type Widget } from "./types";

interface Balance {
  available?: { amount: number; currency: string }[];
  pending?: { amount: number; currency: string }[];
}

export const money: Adapter = async (): Promise<Widget> => {
  try {
    const b = await stripe<Balance>("GET", "/v1/balance");
    /**
     * The dollars in one part of the balance.
     * @param part The amounts Stripe lists, in cents.
     */
    const dollars = (part: Balance["available"]) => (part ?? []).filter((x) => x.currency === "usd").reduce((a, x) => a + x.amount, 0) / 100;
    const available = dollars(b.available);
    const pending = dollars(b.pending);
    return {
      title: "Stripe",
      figure: usd(available + pending),
      caption: "held by Stripe",
      line: [],
      rows: [
        { label: "Ready to pay out", value: usd(available) },
        { label: "On its way", value: usd(pending) },
      ],
      status: "ok",
      note: "",
    };
  } catch (e) {
    return unread("Stripe", e instanceof Error ? e.message : "It could not be read.");
  }
};
