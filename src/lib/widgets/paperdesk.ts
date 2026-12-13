/**
 * widgets/paperdesk.ts. The trading bot: what the account is worth, how today went, and what it holds.
 * Read from the PhantomForge Supabase project, schema `paperdesk`. This adapter only reads.
 *
 * Env: PAPERDESK_SUPABASE_KEY, made by the recipe "supabase-paperdesk-key". Without it the widget waits.
 * The `paperdesk` schema must be one the project's API exposes (Supabase: Settings, API, Exposed schemas).
 */
import { unread, usd, type Adapter, type Widget, type WidgetHolding } from "./types";
import { mergeLots, withPrices, type Lot, type Quote } from "./holdings";

/** The project's address. Public: it is part of every request a browser makes to it. */
const BASE = "https://rqqhaqgelcagsdggjebx.supabase.co/rest/v1";

/**
 * Reads rows from one table of the paperdesk schema.
 * @param key The project's key.
 * @param query The table and its filters, as PostgREST takes them.
 */
async function read<T>(key: string, query: string): Promise<T[]> {
  const res = await fetch(`${BASE}/${query}`, { headers: { apikey: key, Authorization: `Bearer ${key}`, "Accept-Profile": "paperdesk" } });
  if (!res.ok) throw new Error(`Supabase answered ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return (await res.json()) as T[];
}

/**
 * The last month of daily closes for one stock, from Yahoo Finance's chart address. It is not an official
 * API: it needs no key, prices can be fifteen minutes late, and it can stop answering. A stock it does not
 * answer for is shown at what was paid, with no price.
 * @param symbol The ticker, such as "NVDA".
 */
async function quote(symbol: string): Promise<Quote | null> {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1d`, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const r = ((await res.json()) as { chart?: { result?: { meta?: { regularMarketPrice?: number; chartPreviousClose?: number }; timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] } }).chart?.result?.[0];
    const stamps = r?.timestamp ?? [];
    const raw = r?.indicators?.quote?.[0]?.close ?? [];
    const days = stamps.map((t, i) => ({ day: new Date(t * 1000).toISOString().slice(5, 10), close: raw[i] })).filter((d): d is { day: string; close: number } => typeof d.close === "number");
    const price = r?.meta?.regularMarketPrice ?? days[days.length - 1]?.close;
    if (price == null || !days.length) return null;
    return { price, days };
  } catch {
    return null;
  }
}

export const paperdesk: Adapter = async (): Promise<Widget> => {
  const key = process.env.PAPERDESK_SUPABASE_KEY;
  if (!key) return unread("Paperdesk", "Waiting for its key. Paste SUPABASE_ACCESS_TOKEN in the Keys tile and the recipe does the rest.", "waiting");
  try {
    const [status, open] = await Promise.all([
      read<{ last_seen: string | null; state: string | null; message: string | null; day_start_equity: number | null; trades_today: number | null }>(key, "bot_status?select=last_seen,state,message,day_start_equity,trades_today&limit=1"),
      read<Lot>(key, "positions?select=symbol,qty,entry_price&status=eq.open&limit=40"),
    ]);
    const s = status[0];
    const lots = mergeLots(open);
    const quotes = new Map<string, Quote | null>(await Promise.all(lots.map(async (l) => [l.symbol, await quote(l.symbol)] as const)));
    const book = withPrices(lots, quotes);
    const holdings: WidgetHolding[] = book.holdings;
    const quiet = s?.last_seen ? Date.now() - new Date(s.last_seen).getTime() > 2 * 3_600_000 : true;
    const start = s?.day_start_equity != null ? Number(s.day_start_equity) : null;
    return {
      title: "Paperdesk",
      figure: holdings.length ? usd(book.value) : start != null ? usd(start) : "Nothing held",
      caption: holdings.length ? `in ${holdings.length} ${holdings.length === 1 ? "stock" : "stocks"}${book.gain != null ? `, ${book.gain >= 0 ? "up" : "down"} ${usd(Math.abs(book.gain))} on what was paid` : ""}` : "account value at the start of the day",
      line: book.line,
      rows: [
        { label: "The bot", value: s?.state ?? "unknown", status: quiet ? "watch" : "ok" },
        { label: "Account at the start of the day", value: start != null ? usd(start) : "not known" },
        { label: "Trades today", value: String(s?.trades_today ?? 0) },
      ],
      status: quiet ? "watch" : "ok",
      note: quiet ? "The bot has not checked in for over two hours." : book.unpriced ? `No price came back for ${book.unpriced} of ${holdings.length}, so those are shown at what was paid.` : (s?.message ?? ""),
      holdings,
      gain: book.gain,
    };
  } catch (e) {
    return unread("Paperdesk", e instanceof Error ? e.message : "It could not be read.");
  }
};
