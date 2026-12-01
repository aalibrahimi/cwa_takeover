/**
 * GET /api/app/money
 *
 * The wallet and the Stripe summary for the phone app: what is in the Stripe balance, what came in this month
 * and last, the latest payments and the latest payouts to the bank. Read only.
 *
 * Auth: the phone app's sign-in, as `Authorization: Bearer <access token>`. Founders only (CEO and COO).
 *
 * Responses:
 *   200 { "connected": false }                      the site has no Stripe key
 *   200 { "connected": true, "availableCents", "pendingCents", "monthCents", "monthCount", "lastMonthCents",
 *         "partial", "payments": [...], "payouts": [...] }
 *   401 not signed in   403 not a founder   502 Stripe refused
 *
 * Amounts are US dollars in cents. "partial" is true when a month had more than 100 payments, so its total is
 * of the latest 100 only. Months are counted in UTC.
 *
 * Env: STRIPE_SECRET_KEY.
 */

import { appUser, FOUNDER_RANK } from "../../../../lib/appAuth";
import { CURRENCY, stripe } from "../../stripe/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Money {
  amount: number;
  currency: string;
}
interface Charge {
  id: string;
  amount: number;
  amount_refunded: number;
  currency: string;
  created: number;
  paid: boolean;
  status: string;
  description: string | null;
  billing_details?: { name?: string | null; email?: string | null } | null;
}
interface Payout {
  id: string;
  amount: number;
  currency: string;
  status: string;
  arrival_date: number;
}
interface Listed<T> {
  data: T[];
  has_more: boolean;
}

/**
 * The total of the amounts in one currency.
 * @param list Stripe's balance entries, one per currency.
 */
const inDollars = (list: Money[] | undefined) => (list ?? []).filter((m) => m.currency === CURRENCY).reduce((a, m) => a + m.amount, 0);
/**
 * What a list of charges brought in: the successful ones, less what was refunded.
 * @param charges The charges.
 */
const taken = (charges: Charge[]) => charges.filter((c) => c.paid && c.status === "succeeded" && c.currency === CURRENCY).reduce((a, c) => a + c.amount - c.amount_refunded, 0);

export async function GET(req: Request): Promise<Response> {
  const user = await appUser(req);
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  if (user.rank < FOUNDER_RANK) return Response.json({ error: "Founders only." }, { status: 403 });
  if (!process.env.STRIPE_SECRET_KEY) return Response.json({ connected: false });

  const now = new Date();
  const monthStart = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000);
  const lastStart = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1) / 1000);
  try {
    const [balance, month, last, payouts] = await Promise.all([
      stripe<{ available?: Money[]; pending?: Money[] }>("GET", "/balance"),
      stripe<Listed<Charge>>("GET", `/charges?limit=100&created%5Bgte%5D=${monthStart}`),
      stripe<Listed<Charge>>("GET", `/charges?limit=100&created%5Bgte%5D=${lastStart}&created%5Blt%5D=${monthStart}`),
      stripe<Listed<Payout>>("GET", "/payouts?limit=5"),
    ]);
    const good = (c: Charge) => c.paid && c.status === "succeeded" && c.currency === CURRENCY;
    // The latest payments, from this month first and then last month, so the list is not empty on the 1st.
    const payments = [...month.data, ...last.data].filter(good).slice(0, 8).map((c) => ({ id: c.id, amountCents: c.amount - c.amount_refunded, from: c.billing_details?.name || c.billing_details?.email || c.description || "Card payment", at: new Date(c.created * 1000).toISOString() }));
    return Response.json({
      connected: true,
      availableCents: inDollars(balance.available),
      pendingCents: inDollars(balance.pending),
      monthCents: taken(month.data),
      monthCount: month.data.filter(good).length,
      lastMonthCents: taken(last.data),
      partial: month.has_more || last.has_more,
      payments,
      payouts: payouts.data.map((p) => ({ id: p.id, amountCents: p.amount, status: p.status, arrives: new Date(p.arrival_date * 1000).toISOString() })),
    });
  } catch (e) {
    console.error("[app money] Stripe refused", e);
    return Response.json({ error: e instanceof Error ? e.message : "Stripe could not be reached." }, { status: 502 });
  }
}
