/**
 * /app: Takeover on the phone.
 *
 * A small web app for the two founders, made to be added to the iPhone home screen: sign in with the usual
 * Takeover email and password, then three tabs.
 *   Updates   what happened: invoices sent, paid, reminded or failed, and the Friday summary. Also where
 *             notifications are turned on for this phone.
 *   Clients   each client with what they owe and what they have paid.
 *   Chat      the General channel and your direct messages: read, and reply.
 *
 * It talks to the same Supabase project as the desktop app, with the public key, so what a person can see is
 * decided by row-level security there. The app itself is limited to the CEO and COO for now, and so is the
 * data behind Updates. Nothing here can raise an invoice, edit hours or change a setting: that stays on the
 * desktop.
 */

"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { getAppSupabase } from "@/lib/appSupabase";

const FOUNDER_RANK = 99;
/** The founders' roles by name, as the desktop app knows them. Either the rank or the role lets a founder in. */
const FOUNDER_ROLES = ["ceo", "coo"];
/** Where this phone keeps its PIN (as a salted hash, never the digits) and its count of wrong tries. */
const PIN_KEY = "takeover-phone-pin";
const PIN_TRIES_KEY = "takeover-phone-pin-tries";
/** Wrong PINs allowed before the phone is signed out and the password is needed again. */
const MAX_PIN_TRIES = 5;

/**
 * A PIN as a salted hash, so the digits themselves are never stored.
 * @param pin The digits.
 * @param salt What to mix in: the signed-in person's id, so the same PIN hashes differently for each person.
 */
async function hashPin(pin: string, salt: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${pin}`));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
type Tab = "updates" | "clients" | "chat";
interface Me {
  username: string;
  role: string;
  rank: number;
  avatar: string;
}
interface Update {
  id: string;
  created_at: string;
  kind: string;
  title: string;
  body: string | null;
}
interface ClientMoney {
  id: string;
  name: string;
  status: string;
  owed: number;
  paid: number;
}
interface Message {
  msg_id: number;
  sent_by: string;
  created_at: string;
  message: string;
}

/**
 * Dollars with no cents, for lists.
 * @param dollars The amount.
 */
const money = (dollars: number) => `$${Math.round(dollars).toLocaleString("en-US")}`;
/**
 * A time as "3:42 PM" today, or "Nov 28" for another day.
 * @param iso The time.
 */
const when = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
};
/**
 * A chat message as plain words: the reply marker is dropped, and a line that is only a link reads as an attachment.
 * @param raw The stored message.
 */
const words = (raw: string) =>
  (raw ?? "")
    .replace(/\{reply:[^}]*\}/g, "")
    .split("\n")
    .map((l) => (/^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(l.trim()) ? "[image]" : l))
    .join("\n")
    .trim();

const label = "text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500";

export default function PhoneApp() {
  const supabase = getAppSupabase();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("updates");
  const [openChat, setOpenChat] = useState<string | null>(null);
  // False until this phone's PIN has been entered (or set) since the app was opened.
  const [unlocked, setUnlocked] = useState(false);
  // Why someone was turned away, said on the closed screen so it can be fixed without guessing.
  const [why, setWhy] = useState("");

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    // A tapped chat notification opens the app with ?chat=<conversation>.
    const chat = new URLSearchParams(window.location.search).get("chat");
    if (chat) {
      setTab("chat");
      setOpenChat(chat);
    }
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/app-sw.js", { scope: "/app" }).catch(() => undefined);
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  // Who is signed in, from the employee table.
  useEffect(() => {
    if (!session) return setMe(session === null ? null : undefined);
    // A person can have more than one employee row (one per company). The highest rank among them is theirs,
    // which is how the database's own caller_rank() reads it. All columns are read, so a column this page
    // does not know about, or one that is missing, cannot turn a founder away.
    void supabase
      .from("employee")
      .select("*")
      .eq("supa_id", session.user.id)
      .then(({ data, error }) => {
        const rows = ((data ?? []) as Record<string, unknown>[]).sort((a, b) => Number(b.role_rank ?? 0) - Number(a.role_rank ?? 0));
        const top = rows[0];
        setWhy(error ? `The employee record could not be read: ${error.message}` : !top ? `No employee record is linked to ${session.user.email ?? "this sign-in"} in this database.` : `Signed in as ${String(top.username ?? session.user.email)}, role ${String(top.role ?? "none")}, rank ${Number(top.role_rank ?? 0)}.`);
        setMe(top ? { username: String(top.username ?? ""), role: String(top.role ?? ""), rank: Number(top.role_rank ?? 0), avatar: String(top.avatar ?? top.avatarURL ?? "") } : null);
      });
  }, [session, supabase]);

  if (session === undefined || (session && me === undefined)) return <Centered>Loading</Centered>;
  if (!session) return <SignIn />;
  if (!me || (me.rank < FOUNDER_RANK && !FOUNDER_ROLES.includes(me.role.trim().toLowerCase()))) {
    return (
      <Centered>
        <p className="text-lg font-semibold text-white">The phone app is limited to the founders for now.</p>
        {why && <p className="mt-3 max-w-sm text-sm text-neutral-500">{why}</p>}
        <button type="button" onClick={() => void supabase.auth.signOut()} className="mt-5 border border-neutral-700 px-4 py-2 text-sm text-white">
          Sign out
        </button>
      </Centered>
    );
  }

  // Signed in, and a founder. The PIN is this phone's own lock on top of that: set once, asked each time the app opens.
  if (!unlocked) return <PinLock userId={session.user.id} onUnlocked={() => setUnlocked(true)} onGiveUp={() => void supabase.auth.signOut()} />;

  return (
    <div className="mx-auto flex h-dvh max-w-xl flex-col bg-black text-white">
      <header className="flex items-center justify-between border-b border-neutral-800 px-5 pb-3 pt-[calc(env(safe-area-inset-top)+0.875rem)]">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <span aria-hidden className="inline-block h-2.5 w-2.5 bg-red-700" />
          Takeover
        </p>
        <button type="button" onClick={() => void supabase.auth.signOut()} className="text-xs text-neutral-500">
          {me.username} · Sign out
        </button>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        {tab === "updates" && <Updates token={session.access_token} />}
        {tab === "clients" && <Clients />}
        {tab === "chat" && <Chat me={me} open={openChat} onOpen={setOpenChat} />}
      </main>
      <nav aria-label="Sections" className="grid grid-cols-3 border-t border-neutral-800 pb-[env(safe-area-inset-bottom)]">
        {(["updates", "clients", "chat"] as Tab[]).map((t) => (
          <button key={t} type="button" aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)} className={`border-t-2 py-3.5 text-sm capitalize ${tab === t ? "border-red-700 font-semibold text-white" : "border-transparent text-neutral-500"}`}>
            {t}
          </button>
        ))}
      </nav>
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
 * This phone's PIN. The first time, you choose one; after that it is asked every time the app is opened, so
 * the password is only typed once per phone. It is a lock on a phone that is already signed in, not a way to
 * sign in: the digits never leave the phone, only a salted hash is kept, and five wrong tries sign the phone
 * out so the password is needed again.
 * @param userId The signed-in person's id, mixed into the hash.
 * @param onUnlocked Called once the right PIN is entered or a new one is set.
 * @param onGiveUp Called after too many wrong tries, or when the person chooses to sign out.
 */
function PinLock({ userId, onUnlocked, onGiveUp }: { userId: string; onUnlocked: () => void; onGiveUp: () => void }) {
  const [saved] = useState(() => {
    try {
      return localStorage.getItem(PIN_KEY);
    } catch {
      return null;
    }
  });
  const [pin, setPin] = useState("");
  const [first, setFirst] = useState("");
  const [note, setNote] = useState("");
  const setting = !saved;

  /**
   * Checks the PIN, or saves a new one once it has been typed twice.
   * @param e The form's submit event.
   */
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{4,8}$/.test(pin)) return setNote("Use 4 to 8 digits.");
    const hash = await hashPin(pin, userId);
    if (setting) {
      if (!first) {
        setFirst(pin);
        setPin("");
        return setNote("");
      }
      if (first !== pin) {
        setFirst("");
        setPin("");
        return setNote("Those two did not match. Start again.");
      }
      localStorage.setItem(PIN_KEY, hash);
      localStorage.removeItem(PIN_TRIES_KEY);
      return onUnlocked();
    }
    if (hash === saved) {
      localStorage.removeItem(PIN_TRIES_KEY);
      return onUnlocked();
    }
    const tries = Number(localStorage.getItem(PIN_TRIES_KEY) ?? 0) + 1;
    if (tries >= MAX_PIN_TRIES) {
      // Too many wrong tries: forget the PIN and the sign-in. The password is needed again.
      localStorage.removeItem(PIN_KEY);
      localStorage.removeItem(PIN_TRIES_KEY);
      return onGiveUp();
    }
    localStorage.setItem(PIN_TRIES_KEY, String(tries));
    setPin("");
    setNote(`Wrong PIN. ${MAX_PIN_TRIES - tries} ${MAX_PIN_TRIES - tries === 1 ? "try" : "tries"} left before you are signed out.`);
  };

  return (
    <form onSubmit={submit} className="mx-auto flex h-dvh max-w-sm flex-col justify-center gap-4 bg-black px-6">
      <p className="flex items-center gap-2 text-sm font-semibold text-white">
        <span aria-hidden className="inline-block h-2.5 w-2.5 bg-red-700" />
        Takeover
      </p>
      <h1 className="text-3xl font-semibold tracking-tight text-white">{setting ? (first ? "Type it again" : "Choose a PIN") : "Enter your PIN"}</h1>
      {setting && !first && <p className="text-sm text-neutral-400">You will be asked for it each time you open the app on this phone, in place of your password.</p>}
      <input aria-label="PIN" autoFocus type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} className="w-full border border-neutral-700 bg-neutral-950 px-3 py-3 text-center text-2xl tracking-[0.5em] text-white outline-none focus:border-red-700" />
      {note && <p role="alert" className="text-sm text-red-400">{note}</p>}
      <button type="submit" className="bg-red-700 py-3 text-base font-semibold text-white">
        {setting ? (first ? "Save PIN" : "Next") : "Unlock"}
      </button>
      <button type="button" onClick={onGiveUp} className="text-sm text-neutral-500 underline underline-offset-4">
        Sign out and use the password
      </button>
    </form>
  );
}

/** The sign-in form: the same email and password as the desktop app. */
function SignIn() {
  const supabase = getAppSupabase();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /**
   * Signs in.
   * @param e The form's submit event.
   */
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: failed } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (failed) setError(/invalid login/i.test(failed.message) ? "That email and password don't match." : failed.message);
  };
  const field = "w-full border border-neutral-700 bg-neutral-950 px-3 py-3 text-base text-white outline-none focus:border-red-700";
  return (
    <form onSubmit={submit} className="mx-auto flex h-dvh max-w-sm flex-col justify-center gap-4 bg-black px-6">
      <p className="flex items-center gap-2 text-sm font-semibold text-white">
        <span aria-hidden className="inline-block h-2.5 w-2.5 bg-red-700" />
        Takeover
      </p>
      <h1 className="text-3xl font-semibold tracking-tight text-white">Sign in</h1>
      <label className="flex flex-col gap-1.5">
        <span className={label}>Email</span>
        <input className={field} type="email" autoComplete="username" inputMode="email" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={label}>Password</span>
        <input className={field} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <button type="submit" disabled={busy} className="bg-red-700 py-3 text-base font-semibold text-white disabled:opacity-60">
        {busy ? "Signing in" : "Sign in"}
      </button>
    </form>
  );
}

/**
 * The Updates tab: the notifications list, and the switch for notifications on this phone.
 * @param token The signed-in person's access token, for the routes that save this phone's subscription.
 */
function Updates({ token }: { token: string }) {
  const supabase = getAppSupabase();
  const [rows, setRows] = useState<Update[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const { data, error: failed } = await supabase.from("notifications").select("id, created_at, kind, title, body").order("created_at", { ascending: false }).limit(60);
    if (failed) setError(/does not exist|could not find/i.test(failed.message) ? "The notifications table is not there yet. Run migrations/clients_hub_09.sql." : failed.message);
    else setRows((data ?? []) as Update[]);
  }, [supabase]);
  useEffect(() => {
    void load();
    // Fresh whenever the app comes back to the front.
    const onShow = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [load]);

  return (
    <div>
      <PushSwitch token={token} />
      {error && <p className="px-5 py-4 text-sm text-red-400">{error}</p>}
      {rows && rows.length === 0 && <p className="px-5 py-8 text-neutral-500">Nothing yet. Invoices sent, paid and reminded will show here.</p>}
      <ul className="divide-y divide-neutral-900">
        {(rows ?? []).map((u) => (
          <li key={u.id} className="px-5 py-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className={`${label} ${u.kind === "billing_failed" ? "text-red-400" : u.kind === "invoice_paid" ? "text-emerald-400" : ""}`}>{u.kind.replace(/_/g, " ")}</span>
              <span className="shrink-0 text-xs text-neutral-600">{when(u.created_at)}</span>
            </div>
            <p className="mt-1.5 text-[15px] leading-snug text-white">{u.title}</p>
            {u.body && <p className="mt-1 text-sm leading-snug text-neutral-400">{u.body}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Turns notifications on or off for this phone. On an iPhone this only works once the app has been added to
 * the home screen, so it says so when the phone has no way to subscribe.
 * @param token The signed-in person's access token.
 */
function PushSwitch({ token }: { token: string }) {
  const [state, setState] = useState<"checking" | "unsupported" | "off" | "on" | "blocked">("checking");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return setState("unsupported");
    if (Notification.permission === "denied") return setState("blocked");
    void navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => setState(sub ? "on" : "off"));
  }, []);

  /** Asks the phone for permission, subscribes it, and saves the subscription on the site. */
  const turnOn = async () => {
    setBusy(true);
    setNote("");
    try {
      if ((await Notification.requestPermission()) !== "granted") return setState("blocked");
      const { key, error } = (await (await fetch("/api/push/key")).json()) as { key?: string; error?: string };
      if (!key) throw new Error(error ?? "Push is not set up on the site yet.");
      const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
      const res = await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(sub.toJSON()) });
      if (!res.ok) {
        await sub.unsubscribe();
        throw new Error(((await res.json()) as { error?: string }).error ?? "The site could not save this phone.");
      }
      setState("on");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  /** Unsubscribes this phone and removes it from the site. */
  const turnOff = async () => {
    setBusy(true);
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscribe", { method: "DELETE", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setState("off");
    } finally {
      setBusy(false);
    }
  };

  if (state === "checking" || state === "on") {
    return state === "on" ? (
      <div className="flex items-center justify-between border-b border-neutral-900 px-5 py-3">
        <span className="text-sm text-neutral-400">Notifications are on for this phone.</span>
        <button type="button" disabled={busy} onClick={() => void turnOff()} className="text-sm text-neutral-500 underline underline-offset-4">
          Turn off
        </button>
      </div>
    ) : null;
  }
  return (
    <div className="border-b border-neutral-900 px-5 py-4">
      {state === "unsupported" ? (
        <p className="text-sm leading-snug text-neutral-400">
          To get notifications on an iPhone, add this page to your home screen first: tap Share, then Add to Home Screen, and open Takeover from there.
        </p>
      ) : state === "blocked" ? (
        <p className="text-sm leading-snug text-neutral-400">Notifications are blocked for Takeover on this phone. Allow them in Settings, then come back.</p>
      ) : (
        <button type="button" disabled={busy} onClick={() => void turnOn()} className="w-full bg-red-700 py-3 text-sm font-semibold text-white disabled:opacity-60">
          {busy ? "Turning on" : "Turn on notifications for this phone"}
        </button>
      )}
      {note && <p role="alert" className="mt-2 text-sm text-red-400">{note}</p>}
    </div>
  );
}

/** The Clients tab: each client with what they owe and what they have paid, from invoices linked to them. */
function Clients() {
  const supabase = getAppSupabase();
  const [rows, setRows] = useState<ClientMoney[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void (async () => {
      const [clients, invoices] = await Promise.all([supabase.from("client_accounts").select("id, name, status").order("name"), supabase.from("invoices").select("status, subtotal, outcome, client_account_id").not("client_account_id", "is", null)]);
      if (clients.error || invoices.error) return setError((clients.error ?? invoices.error)!.message);
      const sums = new Map<string, { owed: number; paid: number }>();
      for (const i of (invoices.data ?? []) as { status: string; subtotal: number | null; outcome: number | null; client_account_id: string }[]) {
        const s = sums.get(i.client_account_id) ?? { owed: 0, paid: 0 };
        const amount = Number(i.outcome ?? i.subtotal ?? 0);
        if (i.status === "paid") s.paid += amount;
        else s.owed += amount;
        sums.set(i.client_account_id, s);
      }
      setRows(((clients.data ?? []) as { id: string; name: string; status: string }[]).map((c) => ({ ...c, owed: sums.get(c.id)?.owed ?? 0, paid: sums.get(c.id)?.paid ?? 0 })).sort((a, b) => b.owed - a.owed || b.paid - a.paid));
    })();
  }, [supabase]);
  if (error) return <p className="px-5 py-4 text-sm text-red-400">{error}</p>;
  if (!rows) return <p className="px-5 py-8 text-neutral-500">Loading</p>;
  const owed = rows.reduce((a, r) => a + r.owed, 0);
  return (
    <div>
      <div className="grid grid-cols-2 border-b border-neutral-900">
        <div className="px-5 py-5">
          <p className={label}>Owed to you</p>
          <p className="mt-1.5 text-3xl font-semibold tabular-nums">{money(owed)}</p>
        </div>
        <div className="border-l border-neutral-900 px-5 py-5">
          <p className={label}>Paid, all time</p>
          <p className="mt-1.5 text-3xl font-semibold tabular-nums text-neutral-400">{money(rows.reduce((a, r) => a + r.paid, 0))}</p>
        </div>
      </div>
      <ul className="divide-y divide-neutral-900">
        {rows.map((c) => (
          <li key={c.id} className="flex items-center gap-3 px-5 py-4">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] text-white">{c.name}</span>
              <span className="block text-xs capitalize text-neutral-500">{c.status}</span>
            </span>
            <span className="text-right">
              <span className={`block tabular-nums ${c.owed > 0 ? "text-amber-400" : "text-neutral-600"}`}>{c.owed > 0 ? `${money(c.owed)} owed` : "Nothing owed"}</span>
              <span className="block text-xs tabular-nums text-neutral-500">{money(c.paid)} paid</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The Chat tab: the list of conversations, or one conversation with its messages and a box to reply.
 * @param me The signed-in person.
 * @param open The conversation that is open, or null for the list.
 * @param onOpen Opens a conversation, or goes back to the list with null.
 */
function Chat({ me, open, onOpen }: { me: Me; open: string | null; onOpen: (group: string | null) => void }) {
  const supabase = getAppSupabase();
  const [groups, setGroups] = useState<string[]>([]);
  useEffect(() => {
    void supabase
      .from("dm_groups")
      .select("name")
      .contains("subscribers", [me.username])
      .then(({ data }) => setGroups(((data ?? []) as { name: string }[]).map((g) => g.name)));
  }, [supabase, me.username]);

  if (open) return <Conversation me={me} group={open} onBack={() => onOpen(null)} />;
  return (
    <ul className="divide-y divide-neutral-900">
      {["General", ...groups].map((g) => (
        <li key={g}>
          <button type="button" onClick={() => onOpen(g)} className="flex w-full items-center justify-between px-5 py-4 text-left">
            <span className="text-[15px] text-white">{g === "General" ? "General" : g.split(/[-_,]/).filter((n) => n.trim() && n.trim().toLowerCase() !== me.username.toLowerCase()).join(", ") || g}</span>
            <span aria-hidden className="text-neutral-600">›</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * One conversation: its last 60 messages, new ones as they arrive, and a box to reply.
 * @param me The signed-in person.
 * @param group "General", or a direct-message group's name.
 * @param onBack Goes back to the list.
 */
function Conversation({ me, group, onBack }: { me: Me; group: string; onBack: () => void }) {
  const supabase = getAppSupabase();
  const general = group === "General";
  const table = general ? "cwa_chat" : "cwa_dm_chat";
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    let q = supabase.from(table).select("msg_id, sent_by, created_at, message").order("msg_id", { ascending: false }).limit(60);
    if (!general) q = q.eq("dm_group", group);
    const { data, error: failed } = await q;
    if (failed) setError(failed.message);
    else setMessages(((data ?? []) as Message[]).reverse());
  }, [supabase, table, general, group]);

  useEffect(() => {
    void load();
    // New messages as they are sent, the same way the desktop app hears about them.
    const channel = supabase
      .channel(`phone-${table}-${group}`)
      .on("postgres_changes", { event: "*", schema: "public", table }, () => void load())
      .subscribe();
    return () => void supabase.removeChannel(channel);
  }, [supabase, table, group, load]);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [messages.length]);

  /**
   * Sends the reply.
   * @param e The form's submit event.
   */
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setError("");
    // The same row the desktop app writes.
    const row: Record<string, unknown> = { sent_by: me.username, message: text, userAvatar: me.avatar, reply_to: null, reactions: {}, read_by: [me.username], company: "CodeWithAli", image_urls: null };
    if (!general) row.dm_group = group;
    const { error: failed } = await supabase.from(table).insert(row);
    setSending(false);
    if (failed) return setError(failed.message);
    setDraft("");
    void load();
  };

  return (
    <div className="flex h-full flex-col">
      <button type="button" onClick={onBack} className="border-b border-neutral-900 px-5 py-3 text-left text-sm text-neutral-400">
        ‹ {general ? "General" : group}
      </button>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {messages.map((m) => {
          const mine = m.sent_by === me.username;
          return (
            <div key={m.msg_id} className={`mb-3 flex flex-col ${mine ? "items-end" : "items-start"}`}>
              <span className="mb-1 text-[11px] text-neutral-600">
                {mine ? "" : `${m.sent_by} · `}
                {when(m.created_at)}
              </span>
              <span className={`max-w-[85%] whitespace-pre-wrap break-words px-3 py-2 text-[15px] leading-snug ${mine ? "bg-red-900/50 text-white" : "bg-neutral-900 text-neutral-100"}`}>{words(m.message) || "[attachment]"}</span>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      {error && <p role="alert" className="px-5 pb-2 text-sm text-red-400">{error}</p>}
      <form onSubmit={send} className="flex items-end gap-2 border-t border-neutral-900 px-3 py-3">
        <textarea aria-label="Message" rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Message" className="max-h-32 min-h-11 flex-1 resize-none border border-neutral-800 bg-neutral-950 px-3 py-2.5 text-base text-white outline-none focus:border-red-700" />
        <button type="submit" disabled={sending || !draft.trim()} className="h-11 bg-red-700 px-4 text-sm font-semibold text-white disabled:opacity-40">
          Send
        </button>
      </form>
    </div>
  );
}
