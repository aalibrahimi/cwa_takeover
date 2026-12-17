/**
 * /app: Takeover on the phone, and in a browser tab.
 *
 * A web app for the two founders, made to be added to the iPhone home screen. Sign in with your email and
 * PIN, then:
 *   Dashboard   the clock, four figures, what waits on a yes, what needs you, your tasks, unpaid invoices, hours and the latest updates.
 *   Outreach    who to call, the drafts waiting, what went out today, and the switch for sending.
 *   Tasks       yours or everyone's. Tick one off, or give one to someone.
 *   Clients     each client with what they owe, what they paid, time this month and what is not billed yet.
 *   Money       what is owed and what came in this month, then the wallet (Stripe balance) and payouts.
 *   Chat        the General channel and your direct messages.
 *   Updates     everything you were told about, and the switch for notifications on this device.
 *
 * On a phone a bar at the foot holds Home, Tasks, Clients and Updates, and "More" opens a sheet with the rest
 * (Ali, Dec 17, 2026, asked for the look of an iPhone app and picked it from pictures). On a wide screen the
 * sections sit in a rail down the left and the page uses the full width.
 *
 * It talks to the same Supabase project as the desktop app, with the public key, so what a person can see is
 * decided by row-level security there. The app is limited to the CEO and COO for now. It can clock you in and
 * out, tick off and add tasks, tick off what Claude waits on and send chat messages; it cannot raise an invoice, edit hours or change a setting.
 */

"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { getAppSupabase } from "@/lib/appSupabase";
import { Chat } from "./Chat";
import { Clients } from "./Clients";
import { Dashboard } from "./Dashboard";
import { Money } from "./Money";
import { Outreach } from "./Outreach";
import { Tasks } from "./Tasks";
import { Updates } from "./Updates";
import { Glyph, label, type GlyphName } from "./kit";
import { dueAt, isMine, useData, type Me } from "./data";

const FOUNDER_RANK = 99;
/** The founders' roles by name, as the desktop app knows them. Either the rank or the role lets a founder in. */
const FOUNDER_ROLES = ["ceo", "coo"];

export type View = "dashboard" | "outreach" | "tasks" | "clients" | "money" | "chat" | "updates";
/** The four sections on the phone's bar, with their glyphs. The rest are behind "More". */
const TABS: { key: View; name: string; glyph: GlyphName }[] = [
  { key: "dashboard", name: "Home", glyph: "home" },
  { key: "tasks", name: "Tasks", glyph: "check" },
  { key: "clients", name: "Clients", glyph: "people" },
  { key: "updates", name: "Updates", glyph: "bell" },
];
const VIEWS: { key: View; name: string }[] = [
  { key: "dashboard", name: "Home" },
  { key: "outreach", name: "Outreach" },
  { key: "tasks", name: "Tasks" },
  { key: "clients", name: "Clients" },
  { key: "money", name: "Money" },
  { key: "chat", name: "Chat" },
  { key: "updates", name: "Updates" },
];

export default function PhoneApp() {
  const supabase = getAppSupabase();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  // Why someone was turned away, said on the closed screen so it can be fixed without guessing.
  const [why, setWhy] = useState("");

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/app-sw.js", { scope: "/app" }).catch(() => undefined);
    return () => {
      data.subscription.unsubscribe();
    };
  }, [supabase]);

  // Who is signed in, from the employee table.
  const userId = session?.user.id;
  const email = session?.user.email;
  useEffect(() => {
    if (!userId) {
      setMe(session === null ? null : undefined);
      return;
    }
    // A person can have more than one employee row (one per company). The highest rank among them is theirs,
    // which is how the database's own caller_rank() reads it. All columns are read, so a column this page
    // does not know about, or one that is missing, cannot turn a founder away.
    void supabase
      .from("employee")
      .select("*")
      .eq("supa_id", userId)
      .then(({ data, error }) => {
        const rows = ((data ?? []) as Record<string, unknown>[]).sort((a, b) => Number(b.role_rank ?? 0) - Number(a.role_rank ?? 0));
        const top = rows[0];
        setWhy(error ? `The employee record could not be read: ${error.message}` : !top ? `No employee record is linked to ${email ?? "this sign-in"} in this database.` : `Signed in as ${String(top.username ?? email)}, role ${String(top.role ?? "none")}, rank ${Number(top.role_rank ?? 0)}.`);
        setMe(top ? { id: userId, username: String(top.username ?? ""), role: String(top.role ?? ""), rank: Number(top.role_rank ?? 0), avatar: String(top.avatar ?? top.avatarURL ?? "") } : null);
      });
    // Keyed on the person, not the session object, so an hourly token refresh does not read it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, supabase]);

  if (session === undefined || (session && me === undefined)) return <Centered>Loading</Centered>;
  if (!session) return <SignIn />;
  if (!me || (me.rank < FOUNDER_RANK && !FOUNDER_ROLES.includes(me.role.trim().toLowerCase()))) {
    return (
      <Centered>
        <p className="text-lg font-semibold text-white">The phone app is limited to the founders for now.</p>
        {why && <p className="mt-3 max-w-sm text-sm text-neutral-500">{why}</p>}
        <button type="button" onClick={() => void supabase.auth.signOut()} className="mt-5 rounded-full bg-[#1c1c1e] px-5 py-2 text-sm text-white">
          Sign out
        </button>
      </Centered>
    );
  }
  return <Shell me={me} token={session.access_token} />;
}

/**
 * The app once someone is signed in: the menu, the header and the open section.
 * @param me The signed-in person.
 * @param token Their access token, for the site's own routes.
 */
function Shell({ me, token }: { me: Me; token: string }) {
  const supabase = getAppSupabase();
  const data = useData(token);
  const [view, setView] = useState<View>("dashboard");
  const [openChat, setOpenChat] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);

  // A tapped notification opens the app at the right place: ?chat=<conversation> or ?go=<section>.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const chat = query.get("chat");
    const section = query.get("go");
    if (chat) {
      setView("chat");
      setOpenChat(chat);
    } else if (section && VIEWS.some((v) => v.key === section)) setView(section as View);
    if (chat || section) window.history.replaceState(null, "", window.location.pathname);
  }, []);
  // Escape closes the menu.
  useEffect(() => {
    if (!menu) return;
    /**
     * Closes the menu on Escape.
     * @param e The key press.
     */
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  /**
   * Opens a section and closes the menu.
   * @param next The section.
   */
  const go = (next: View) => {
    setView(next);
    setMenu(false);
  };

  // The small counts beside the menu's entries.
  const endOfToday = new Date(new Date().setHours(23, 59, 59, 999));
  const counts: Partial<Record<View, number>> = {
    tasks: data.tasks.filter((t) => t.status !== "done" && isMine(t, me.username) && (dueAt(t)?.getTime() ?? Infinity) <= endOfToday.getTime()).length,
    money: data.invoices.filter((i) => i.status !== "paid").length,
  };
  const title = VIEWS.find((v) => v.key === view)?.name ?? "";
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  const nav = (
    <nav aria-label="Sections" className="flex flex-1 flex-col">
      <p className="flex items-center gap-2 px-5 pb-5 pt-[calc(env(safe-area-inset-top)+1.25rem)] text-sm font-semibold text-white">
        <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-full bg-rose-500" />
        Takeover
      </p>
      <ul className="flex-1 px-2">
        {VIEWS.map((v) => (
          <li key={v.key}>
            <button type="button" aria-current={view === v.key ? "page" : undefined} onClick={() => go(v.key)} className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-[15px] transition-colors duration-200 ease-out ${view === v.key ? "bg-[#1c1c1e] font-semibold text-white" : "text-neutral-400 hover:text-white"}`}>
              {v.name}
              {counts[v.key] ? <span className="text-xs tabular-nums text-orange-400">{counts[v.key]}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      <div className="border-t border-neutral-900 px-5 py-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
        <p className="truncate text-sm text-white">{me.username}</p>
        <p className={`${label} mt-0.5`}>{me.role || "Founder"}</p>
        <button type="button" onClick={() => void supabase.auth.signOut()} className="mt-3 text-sm text-neutral-500 underline underline-offset-4 hover:text-white">
          Sign out
        </button>
      </div>
    </nav>
  );

  const onBar = TABS.some((t) => t.key === view);
  const rest = VIEWS.filter((v) => !TABS.some((t) => t.key === v.key));

  return (
    <div className="flex h-dvh bg-black text-white" style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif' }}>
      <aside className="hidden w-56 shrink-0 flex-col border-r border-white/[0.08] lg:flex">{nav}</aside>

      {/* "More": a sheet from the foot with the sections that are not on the bar, and signing out. */}
      {menu && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="More">
          <button type="button" aria-label="Close" onClick={() => setMenu(false)} className="absolute inset-0 bg-black/60" />
          <div className="absolute inset-x-0 bottom-0 rounded-t-[28px] bg-[#1c1c1e] px-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-3">
            <span aria-hidden className="mx-auto block h-1 w-9 rounded-full bg-neutral-600" />
            <ul className="mt-4 overflow-hidden rounded-[16px] bg-[#2c2c2e]">
              {rest.map((v) => (
                <li key={v.key} className="border-t border-white/[0.08] first:border-t-0">
                  <button type="button" aria-current={view === v.key ? "page" : undefined} onClick={() => go(v.key)} className="flex w-full items-center justify-between px-4 py-3.5 text-left text-[17px] text-white active:bg-[#3a3a3c]">
                    {v.name}
                    <span className="flex items-center gap-2 text-neutral-500">
                      {counts[v.key] ? <span className="text-sm tabular-nums text-orange-400">{counts[v.key]}</span> : null}
                      <Glyph name="arrow" size={13} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex items-center justify-between px-1">
              <p className="min-w-0 truncate text-[15px] text-neutral-400">
                {me.username} · {me.role || "Founder"}
              </p>
              <button type="button" onClick={() => void supabase.auth.signOut()} className="text-[15px] font-medium text-rose-400">
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* A large title, as on an iPhone: the day above "Hello" on Home, the section's name elsewhere. */}
        <header className="px-5 pb-2 pt-[calc(env(safe-area-inset-top)+0.9rem)] lg:px-6 lg:pb-3 lg:pt-5">
          <p className="truncate text-[13px] font-semibold uppercase tracking-wide text-neutral-500">{view === "dashboard" ? today : data.loading ? "Loading" : "\u00a0"}</p>
          <h1 className="truncate text-[32px] font-extrabold leading-tight tracking-tight">{view === "dashboard" ? `Hello, ${me.username}` : title}</h1>
        </header>
        {data.problems.length > 0 && (
          <div role="alert" className="mx-4 mb-2 rounded-[14px] bg-[#1c1c1e] px-4 py-2.5 text-sm leading-snug text-orange-400 lg:mx-6">
            {data.problems.join(" ")}
          </div>
        )}
        {/* Room at the foot for the bar, so the last row and the chat box are never under it. */}
        <main className={`min-h-0 flex-1 pb-[calc(env(safe-area-inset-bottom)+5.75rem)] lg:pb-0 ${view === "chat" ? "overflow-hidden" : "overflow-y-auto"}`}>
          {view === "dashboard" && <Dashboard me={me} data={data} go={go} />}
          {view === "outreach" && <Outreach token={token} />}
          {view === "tasks" && <Tasks me={me} data={data} />}
          {view === "clients" && <Clients data={data} />}
          {view === "money" && <Money data={data} />}
          {view === "chat" && <Chat me={me} open={openChat} onOpen={setOpenChat} />}
          {view === "updates" && <Updates data={data} token={token} />}
        </main>

        {/* The bar at the foot: a floating rounded strip, blurred over what scrolls under it. */}
        <nav aria-label="Sections" className="absolute inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.6rem)] z-30 flex h-16 items-center justify-around rounded-[32px] border border-white/[0.08] bg-[#262628]/80 backdrop-blur-xl lg:hidden">
          {TABS.map((t) => (
            <button key={t.key} type="button" aria-current={view === t.key ? "page" : undefined} onClick={() => go(t.key)} className={`relative flex h-full flex-1 flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors duration-200 ease-out ${view === t.key ? "text-rose-400" : "text-neutral-500"}`}>
              <Glyph name={t.glyph} size={21} />
              {t.name}
              {counts[t.key] ? <span className="absolute right-[26%] top-2 min-w-4 rounded-full bg-rose-500 px-1 text-center text-[10px] font-bold leading-4 text-white">{counts[t.key]}</span> : null}
            </button>
          ))}
          <button type="button" aria-expanded={menu} onClick={() => setMenu(true)} className={`flex h-full flex-1 flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors duration-200 ease-out ${onBar ? "text-neutral-500" : "text-rose-400"}`}>
            <Glyph name="more" size={21} />
            {onBar ? "More" : title}
          </button>
        </nav>
      </div>
    </div>
  );
}

/**
 * A full-screen message in the middle of the page.
 * @param children What to show.
 */
function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-dvh flex-col items-center justify-center bg-black px-8 text-center text-neutral-400">{children}</div>;
}

/**
 * The sign-in form: your email and your PIN. The PIN is checked by the site, which then signs this phone in
 * as you. The password still works, behind "Use my password".
 */
function SignIn() {
  const supabase = getAppSupabase();
  const [email, setEmail] = useState("");
  const [secret, setSecret] = useState("");
  const [usePassword, setUsePassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /**
   * Signs in, with the PIN or with the password.
   * @param e The form's submit event.
   */
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (usePassword) {
        const { error: failed } = await supabase.auth.signInWithPassword({ email: email.trim(), password: secret });
        if (failed) setError(/invalid login/i.test(failed.message) ? "That email and password don't match." : failed.message);
        return;
      }
      const res = await fetch("/api/app/pin-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: email.trim(), pin: secret }) });
      const answer = (await res.json()) as { tokenHash?: string; error?: string };
      if (!res.ok || !answer.tokenHash) return setError(answer.error ?? "Sign-in failed.");
      const { error: failed } = await supabase.auth.verifyOtp({ token_hash: answer.tokenHash, type: "magiclink" });
      if (failed) setError(failed.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };
  const field = "w-full rounded-xl bg-[#1c1c1e] px-3.5 py-3 text-base text-white outline-none focus:ring-2 focus:ring-rose-500/60";
  return (
    <form onSubmit={submit} className="mx-auto flex h-dvh max-w-sm flex-col justify-center gap-4 bg-black px-6">
      <p className="flex items-center gap-2 text-sm font-semibold text-white">
        <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-full bg-rose-500" />
        Takeover
      </p>
      <h1 className="text-3xl font-semibold tracking-tight text-white">Sign in</h1>
      <label className="flex flex-col gap-1.5">
        <span className={label}>Email</span>
        <input className={field} type="email" autoComplete="username" inputMode="email" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={label}>{usePassword ? "Password" : "PIN"}</span>
        {usePassword ? (
          <input className={field} type="password" autoComplete="current-password" required value={secret} onChange={(e) => setSecret(e.target.value)} />
        ) : (
          <input className={`${field} text-center text-2xl tracking-[0.5em]`} type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" maxLength={8} required value={secret} onChange={(e) => setSecret(e.target.value.replace(/\D/g, ""))} />
        )}
      </label>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <button type="submit" disabled={busy} className="rounded-xl bg-rose-600 py-3 text-base font-semibold text-white disabled:opacity-60">
        {busy ? "Signing in" : "Sign in"}
      </button>
      <button
        type="button"
        onClick={() => {
          setUsePassword((p) => !p);
          setSecret("");
          setError("");
        }}
        className="text-sm text-neutral-500 underline underline-offset-4"
      >
        {usePassword ? "Use my PIN" : "Use my password"}
      </button>
    </form>
  );
}
