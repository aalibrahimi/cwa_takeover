/**
 * widgets/paperdesk.ts. The trading bot: what the account is worth, how today went, and what it holds.
 * Read from the PhantomForge Supabase project, schema `paperdesk`. This adapter only reads.
 *
 * Env: PAPERDESK_SUPABASE_KEY, made by the recipe "supabase-paperdesk-key". Without it the widget waits.
 * The `paperdesk` schema must be one the project's API exposes (Supabase: Settings, API, Exposed schemas).
 */
import { unread, usd, type Adapter, type Widget } from "./types";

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

export const paperdesk: Adapter = async (): Promise<Widget> => {
  const key = process.env.PAPERDESK_SUPABASE_KEY;
  if (!key) return unread("Paperdesk", "Waiting for its key. Paste SUPABASE_ACCESS_TOKEN in the Keys tile and the recipe does the rest.", "waiting");
  try {
    const [status, days, open] = await Promise.all([
      read<{ last_seen: string | null; state: string | null; message: string | null; day_start_equity: number | null; trades_today: number | null }>(key, "bot_status?select=last_seen,state,message,day_start_equity,trades_today&limit=1"),
      read<{ day: string; equity: number }>(key, "equity_daily?select=day,equity&order=day.desc&limit=30"),
      read<{ symbol: string; qty: number; entry_price: number }>(key, "positions?select=symbol,qty,entry_price&status=eq.open&limit=20"),
    ]);
    const s = status[0];
    const line = [...days].reverse().map((d) => ({ label: d.day.slice(5), value: Number(d.equity) }));
    const now = line.length ? line[line.length - 1].value : null;
    const start = s?.day_start_equity != null ? Number(s.day_start_equity) : null;
    const change = now != null && start != null ? now - start : null;
    const quiet = s?.last_seen ? Date.now() - new Date(s.last_seen).getTime() > 2 * 3_600_000 : true;
    return {
      title: "Paperdesk",
      figure: now != null ? usd(now) : s?.day_start_equity != null ? usd(Number(s.day_start_equity)) : "No days yet",
      caption: change != null ? `${change >= 0 ? "up" : "down"} ${usd(Math.abs(change))} today` : now != null ? "account value" : "account value at the start of the day",
      line,
      rows: [
        { label: "The bot", value: s?.state ?? "unknown", status: quiet ? "watch" : "ok" },
        { label: "Last seen", value: s?.last_seen ? new Date(s.last_seen).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }) : "never" },
        { label: "Trades today", value: String(s?.trades_today ?? 0) },
        { label: "Open positions", value: open.length ? open.map((p) => p.symbol).slice(0, 6).join(", ") : "none" },
      ],
      status: quiet ? "watch" : "ok",
      note: quiet ? "The bot has not checked in for over two hours." : (s?.message ?? ""),
    };
  } catch (e) {
    return unread("Paperdesk", e instanceof Error ? e.message : "It could not be read.");
  }
};
