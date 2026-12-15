/**
 * What the phone app reads from the database, and the sums made from it. Everything comes through the
 * signed-in person's own access, so row-level security decides what is seen, the same as on the desktop.
 */

import { useCallback, useEffect, useState } from "react";
import { getAppSupabase } from "@/lib/appSupabase";
import { overnightOf, type ClaudeDid, type JobRun, type Overnight } from "@/lib/overnight";
import { localDay } from "./kit";

export interface Me {
  /** The person's sign-in id, which their shifts are kept under. */
  id: string;
  username: string;
  role: string;
  rank: number;
  avatar: string;
}
export interface Client {
  id: string;
  name: string;
  status: string;
  contact_name: string | null;
  contact_email: string | null;
  hourly_rate_cents: number | null;
  monthly_hours_budget: number | null;
  auto_billing?: boolean;
  auto_reminders?: boolean;
  billing_cadence?: string | null;
}
export interface Invoice {
  invoice_id: number;
  invoice_title: string | null;
  client_name: string | null;
  status: string;
  subtotal: number | null;
  outcome: number | null;
  creation_date: number | string | null;
  client_account_id: string | null;
  reminder_count?: number | null;
  paid_at?: string | null;
}
export interface Entry {
  client_id: string;
  date: string;
  start_time: string | null;
  duration_minutes: number;
  is_billable: boolean;
  invoice_id: number | null;
}
export interface Task {
  todo_id: number;
  title: string;
  status: string;
  priority: string | null;
  assignee: string[] | null;
  deadline: string | null;
  assigned_by: string | null;
  created_at: string;
  completed_at: string | null;
  /** The client the task is for, or null for a company task. Absent until migrations/tasks_01_clients.sql is run. */
  client_id?: string | null;
  /** The client's project the task is for, or null for none. */
  client_project_id?: string | null;
}
export interface Project {
  id: string;
  client_id: string;
  name: string;
  status: string;
}
export interface Update {
  id: string;
  created_at: string;
  kind: string;
  title: string;
  body: string | null;
}
export interface Wallet {
  connected: boolean;
  availableCents?: number;
  pendingCents?: number;
  monthCents?: number;
  monthCount?: number;
  lastMonthCents?: number;
  partial?: boolean;
  payments?: { id: string; amountCents: number; from: string; at: string }[];
  payouts?: { id: string; amountCents: number; status: string; arrives: string }[];
  error?: string;
}
export interface Data {
  clients: Client[];
  invoices: Invoice[];
  entries: Entry[];
  tasks: Task[];
  /** Every client's projects. Empty until the projects table exists. */
  projects: Project[];
  updates: Update[];
  /** What ran by itself in the last 24 hours: the scheduled jobs and what Claude finished. */
  overnight: Overnight;
  /** Null until Stripe has answered. */
  wallet: Wallet | null;
  /** What could not be read, in plain words. Empty when everything loaded. */
  problems: string[];
  loading: boolean;
  reload: () => void;
}

/**
 * What an invoice is for, in dollars: the total after adjustment and discount, or the subtotal on an old one.
 * @param i The invoice.
 */
export const amount = (i: Invoice) => Number(i.outcome ?? i.subtotal ?? 0);
/**
 * When an invoice was made, or null when its date cannot be read.
 * @param i The invoice.
 */
export const madeAt = (i: Invoice): Date | null => {
  const raw = i.creation_date;
  if (raw === null || raw === undefined || raw === "") return null;
  const d = new Date(/^\d+$/.test(String(raw)) ? Number(raw) : raw);
  return Number.isNaN(d.getTime()) ? null : d;
};
/**
 * A task's deadline as a date, or null when it has none or it cannot be read (deadlines are free text).
 * @param t The task.
 */
export const dueAt = (t: Task): Date | null => {
  const raw = (t.deadline ?? "").trim();
  if (!raw) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59` : raw);
  return Number.isNaN(d.getTime()) ? null : d;
};
/**
 * What a task is for, in words: "Company" for anything that is not client work, or "Revora" or
 * "Revora · Booking API". A task whose client has been removed reads as a company task.
 * @param t The task.
 * @param clients Every client.
 * @param projects Every project.
 */
export const placeOf = (t: Task, clients: Client[], projects: Project[]): string => {
  const client = t.client_id ? clients.find((c) => c.id === t.client_id) : undefined;
  if (!client) return "Company";
  const project = t.client_project_id ? projects.find((p) => p.id === t.client_project_id && p.client_id === client.id) : undefined;
  return project ? `${client.name} · ${project.name}` : client.name;
};

/**
 * Whether a task is given to a person.
 * @param t The task.
 * @param username The person.
 */
/**
 * Orders open tasks the way they need doing: the soonest due first, one with no date last, and the higher
 * priority first when two are due together.
 * @param a One task.
 * @param b Another.
 */
export const byUrgency = (a: Task, b: Task) => (dueAt(a)?.getTime() ?? Infinity) - (dueAt(b)?.getTime() ?? Infinity) || ({ high: 3, medium: 2, low: 1 }[b.priority ?? "medium"] ?? 2) - ({ high: 3, medium: 2, low: 1 }[a.priority ?? "medium"] ?? 2);
/**
 * A conversation's name as a person reads it: "General", a channel's own name, or for a direct message
 * (kept as "dm::Ali::Sem") the other person's name.
 * @param group The conversation as it is kept.
 * @param me The signed-in person's username.
 */
export const chatTitle = (group: string, me: string) => {
  if (!group.startsWith("dm::")) return group === "General" ? "General" : group.split(/[-_,]/).filter((n) => n.trim() && n.trim().toLowerCase() !== me.toLowerCase()).join(", ") || group;
  const people = group.split("::").slice(1).map((n) => n.trim()).filter(Boolean);
  return people.filter((n) => n.toLowerCase() !== me.toLowerCase()).join(", ") || people[0] || group;
};
export const isMine = (t: Task, username: string) => (t.assignee ?? []).some((a) => a.toLowerCase() === username.toLowerCase());

/**
 * The days an entry covers. An entry logged as a whole week covers each day from its start to its date, so a
 * chart can spread it evenly; any other entry covers its own day.
 * @param e The entry.
 */
export function daysCovered(e: Entry): string[] {
  if (!e.start_time) return [e.date];
  const first = new Date(e.start_time);
  if (Number.isNaN(first.getTime()) || localDay(first) >= e.date) return [e.date];
  const days: string[] = [];
  const d = new Date(first.getFullYear(), first.getMonth(), first.getDate());
  while (localDay(d) <= e.date && days.length <= 14) {
    days.push(localDay(d));
    d.setDate(d.getDate() + 1);
  }
  return days.length > 14 ? [e.date] : days;
}

export interface ClientSums {
  owed: number;
  paid: number;
  unpaid: Invoice[];
  /** Minutes worked this calendar month. */
  monthMinutes: number;
  /** Billable minutes not on any invoice yet. */
  unbilledMinutes: number;
  /** What the unbilled time is worth at the client's rate, in dollars. Null with no rate. */
  unbilledValue: number | null;
  lastInvoice: Invoice | null;
}

/**
 * The money and time for one client.
 * @param client The client.
 * @param invoices Every invoice.
 * @param entries Every time entry read.
 */
export function sumsFor(client: Client, invoices: Invoice[], entries: Entry[]): ClientSums {
  const theirs = invoices.filter((i) => i.client_account_id === client.id).sort((a, b) => (madeAt(b)?.getTime() ?? 0) - (madeAt(a)?.getTime() ?? 0));
  const unpaid = theirs.filter((i) => i.status !== "paid");
  const month = localDay(new Date()).slice(0, 7);
  const mine = entries.filter((e) => e.client_id === client.id);
  const unbilledMinutes = mine.filter((e) => e.is_billable && e.invoice_id === null).reduce((a, e) => a + e.duration_minutes, 0);
  return {
    owed: unpaid.reduce((a, i) => a + amount(i), 0),
    paid: theirs.filter((i) => i.status === "paid").reduce((a, i) => a + amount(i), 0),
    unpaid,
    monthMinutes: mine.filter((e) => e.date.startsWith(month)).reduce((a, e) => a + e.duration_minutes, 0),
    unbilledMinutes,
    unbilledValue: client.hourly_rate_cents ? (unbilledMinutes / 60) * (client.hourly_rate_cents / 100) : null,
    lastInvoice: theirs[0] ?? null,
  };
}

/**
 * Reads everything the app shows, and reads it again when the app comes back to the front or when a task,
 * invoice, client or notification changes.
 * @param token The signed-in person's access token, for the Stripe summary.
 * @returns The data, what could not be read, and a way to read it again.
 */
export function useData(token: string): Data {
  const supabase = getAppSupabase();
  const [state, setState] = useState<Omit<Data, "reload" | "wallet">>({ clients: [], invoices: [], entries: [], tasks: [], projects: [], updates: [], overnight: { failed: [], ran: [], claude: [] }, problems: [], loading: true });
  const [wallet, setWallet] = useState<Wallet | null>(null);

  const reload = useCallback(() => {
    const since = new Date();
    since.setDate(since.getDate() - 92);
    const dayAgo = new Date(Date.now() - 24 * 3_600_000);
    void Promise.all([
      supabase.from("client_accounts").select("*").order("name"),
      supabase.from("invoices").select("*"),
      supabase.from("time_entries").select("client_id, date, start_time, duration_minutes, is_billable, invoice_id").not("client_id", "is", null).gte("date", localDay(since)),
      // Every column, so tasks still load on a database where they cannot be given a client yet.
      supabase.from("cwa_todos").select("*").order("created_at", { ascending: false }).limit(300),
      supabase.from("notifications").select("id, created_at, kind, title, body").order("created_at", { ascending: false }).limit(80),
      supabase.from("client_projects").select("id, client_id, name, status"),
      supabase.from("job_runs").select("job, ok, summary, ran_at").gte("ran_at", dayAgo.toISOString()).order("ran_at", { ascending: false }).limit(1000),
      supabase.from("claude_notes").select("title, at").eq("kind", "did").gte("at", dayAgo.toISOString()).order("at", { ascending: false }).limit(50),
    ]).then(([clients, invoices, entries, tasks, updates, projects, runs, notes]) => {
      const problems: string[] = [];
      /**
       * Notes a read that failed, in plain words.
       * @param what What was being read.
       * @param error The failure, if any.
       */
      const note = (what: string, error: { message: string } | null) => {
        if (error) problems.push(/does not exist|could not find/i.test(error.message) ? `${what} are not set up in the database yet.` : `${what} could not be read: ${error.message}`);
      };
      note("Clients", clients.error);
      note("Invoices", invoices.error);
      note("Hours", entries.error);
      note("Tasks", tasks.error);
      note("Updates", updates.error);
      note("The jobs that ran", runs.error);
      note("Claude's finished work", notes.error);
      setState({
        clients: (clients.data ?? []) as Client[],
        invoices: (invoices.data ?? []) as Invoice[],
        entries: (entries.data ?? []) as Entry[],
        // An archived task was set aside on the desktop: it is not open work, so the phone leaves it out.
        tasks: ((tasks.data ?? []) as Task[]).filter((t) => t.status !== "archived"),
        // A missing projects table is not a problem to report: there are simply no projects yet.
        projects: (projects.data ?? []) as Project[],
        updates: (updates.data ?? []) as Update[],
        // A read that failed here leaves the card saying nothing was recorded, and is named with the others.
        overnight: overnightOf((runs.data ?? []) as JobRun[], (notes.data ?? []) as ClaudeDid[], dayAgo),
        problems,
        loading: false,
      });
    });
    void fetch("/api/app/money", { headers: { authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const body = (await r.json()) as Wallet;
        setWallet(r.ok ? body : { connected: false, error: body.error ?? "The Stripe summary could not be read." });
      })
      .catch(() => setWallet({ connected: false, error: "The Stripe summary could not be reached." }));
  }, [supabase, token]);

  useEffect(() => {
    reload();
    /** Reads again when the app comes back to the front. */
    const onShow = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", onShow);
    const channel = supabase.channel("phone-data");
    for (const table of ["cwa_todos", "invoices", "client_accounts", "notifications"]) channel.on("postgres_changes", { event: "*", schema: "public", table }, () => reload());
    channel.subscribe();
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      void supabase.removeChannel(channel);
    };
  }, [reload, supabase]);

  return { ...state, wallet, reload };
}
