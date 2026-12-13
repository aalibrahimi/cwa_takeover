/**
 * widgets/holdings.ts. The arithmetic behind a widget that holds stocks: lots of the same stock become one
 * holding, and prices turn holdings into worth, gain and a line over the last month. Pure, so it is tested.
 */
import type { WidgetHolding } from "./types";

/** One purchase as the bot keeps it. */
export interface Lot {
  symbol: string;
  qty: number;
  entry_price: number;
}

/** A stock's latest price and its daily closes, oldest first. */
export interface Quote {
  price: number;
  days: { day: string; close: number }[];
}

/**
 * Puts lots of the same stock together: shares add up, and the price paid is averaged by shares.
 * @param lots Every open purchase.
 */
export function mergeLots(lots: Lot[]): { symbol: string; shares: number; entry: number }[] {
  const by = new Map<string, { shares: number; cost: number }>();
  for (const l of lots) {
    const qty = Number(l.qty);
    if (!(qty > 0)) continue;
    const held = by.get(l.symbol) ?? { shares: 0, cost: 0 };
    by.set(l.symbol, { shares: held.shares + qty, cost: held.cost + qty * Number(l.entry_price) });
  }
  return [...by].map(([symbol, h]) => ({ symbol, shares: h.shares, entry: h.cost / h.shares }));
}

/** A percentage to one decimal place. */
const pct = (now: number, then: number) => (then > 0 ? Math.round(((now - then) / then) * 1000) / 10 : 0);

/**
 * Prices each holding and adds them up.
 * @param lots The holdings, one a stock, from mergeLots.
 * @param quotes Each stock's quote by ticker, null or missing for a stock with no answer.
 * @returns holdings biggest first; value, what they are worth (a stock with no price counts at what was paid);
 * gain against what was paid, over the priced ones, null when none is priced; line, what today's shares were
 * worth on each day every priced stock has a close for; unpriced, how many had no price.
 */
export function withPrices(lots: { symbol: string; shares: number; entry: number }[], quotes: Map<string, Quote | null>): { holdings: WidgetHolding[]; value: number; gain: number | null; line: { label: string; value: number }[]; unpriced: number } {
  const holdings: WidgetHolding[] = lots
    .map((l) => {
      const q = quotes.get(l.symbol) ?? null;
      const closes = q?.days.map((d) => d.close) ?? [];
      const before = closes.length > 1 ? closes[closes.length - 2] : null;
      return {
        symbol: l.symbol,
        shares: l.shares,
        entry: l.entry,
        price: q?.price ?? null,
        dayPct: q && before != null ? pct(q.price, before) : null,
        gainPct: q ? pct(q.price, l.entry) : null,
        value: l.shares * (q?.price ?? l.entry),
        spark: closes,
      };
    })
    .sort((a, b) => b.value - a.value);
  const priced = holdings.filter((h) => h.price != null);
  const gain = priced.length ? priced.reduce((sum, h) => sum + h.shares * ((h.price as number) - h.entry), 0) : null;
  // The line only has a point for a day every priced stock traded on, so a missing close never dents it.
  const perDay = new Map<string, { sum: number; n: number }>();
  for (const h of priced) for (const d of quotes.get(h.symbol)?.days ?? []) perDay.set(d.day, { sum: (perDay.get(d.day)?.sum ?? 0) + h.shares * d.close, n: (perDay.get(d.day)?.n ?? 0) + 1 });
  const line = [...perDay].filter(([, v]) => v.n === priced.length).sort(([a], [b]) => a.localeCompare(b)).map(([label, v]) => ({ label, value: Math.round(v.sum) }));
  return { holdings, value: holdings.reduce((sum, h) => sum + h.value, 0), gain, line, unpriced: holdings.length - priced.length };
}
