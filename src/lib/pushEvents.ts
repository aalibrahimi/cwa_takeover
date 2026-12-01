/**
 * What the database tells the site about, and who is told on their phone.
 *
 * Some things are written straight to the database by the desktop app, so the site only hears of them when
 * the database says so (migrations/phone_03_events.sql in the desktop repo sets that up). Each one arrives
 * here as { type, table, record, old_record }:
 *
 *   cwa_chat, cwa_dm_chat   a new message       pushed to the channel or the conversation, but not the sender
 *   cwa_todos               a task assigned     pushed to the people it was given to, when a founder gave it
 *   client_accounts         a client added      pushed to both founders
 *   invoices                made by hand, or    pushed to both founders. The automatic Friday invoices and
 *                           marked paid         Stripe payments already say so themselves, and are not repeated.
 *
 * Tasks, clients and invoices are also kept in the notifications list, so they show under Updates.
 */

import { db } from "../app/api/stripe/shared";
import { notify } from "./notify";
import { pushToPhones } from "./push";

export interface TableEvent {
  type?: string;
  table?: string;
  record?: Record<string, unknown> | null;
  old_record?: Record<string, unknown> | null;
}

/**
 * A value as trimmed text, or "" when it is not text.
 * @param v The value.
 */
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/**
 * A value as a list of names.
 * @param v The value: an array of text, or anything else for none.
 */
const names = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
/**
 * Whether two names are the same person, whatever the capitals.
 * @param a One name.
 * @param b The other.
 */
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/**
 * Names as "Ali", "Ali and Hanif" or "Ali, Hanif and Sem".
 * @param list The names.
 */
const listed = (list: string[]) => (list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);
/**
 * Dollars as "$1,625" or "$1,625.50".
 * @param dollars The amount.
 */
const usd = (dollars: number) => `$${dollars.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(dollars) ? 0 : 2, maximumFractionDigits: 2 })}`;

/**
 * Whether a username belongs to the CEO or COO.
 * @param username The name as the employee table has it.
 */
async function isFounder(username: string): Promise<boolean> {
  if (!username) return false;
  const rows = await db<{ role: string | null; role_rank: number | null }>("GET", `employee?username=eq.${encodeURIComponent(username)}&select=role,role_rank`).catch(() => []);
  return rows.some((r) => Number(r.role_rank ?? 0) >= 99 || ["ceo", "coo"].includes((r.role ?? "").trim().toLowerCase()));
}

/**
 * A new chat message: pushed to the channel, or to the people in the conversation, but not to the sender.
 * @param table "cwa_chat" for General, "cwa_dm_chat" for a direct message.
 * @param record The message row.
 * @returns How many phones were told.
 */
async function chatMessage(table: string, record: Record<string, unknown>): Promise<number> {
  const sender = text(record.sent_by);
  if (!sender) return 0;
  // The words of the message only: no reply marker, no image addresses.
  const words = text(record.message).replace(/\{reply:[^}]*\}/g, "").split("\n").filter((l) => !/^https?:\/\/\S+$/.test(l.trim())).join(" ").replace(/\s+/g, " ").trim();
  const said = words ? (words.length > 140 ? `${words.slice(0, 137)}...` : words) : "Sent an attachment";
  let only: string[] | undefined;
  let where = "General";
  if (table === "cwa_dm_chat") {
    where = text(record.dm_group);
    const [row] = await db<{ subscribers: string[] | null }>("GET", `dm_groups?name=eq.${encodeURIComponent(where)}&select=subscribers&limit=1`).catch(() => []);
    only = row?.subscribers ?? [];
    if (!only.length) return 0;
  }
  return pushToPhones({ title: table === "cwa_chat" ? `${sender} in General` : sender, body: said, url: `/app?chat=${encodeURIComponent(where)}`, tag: `chat-${where}` }, sender, only);
}

/**
 * A task given to someone. Told to the people it was given to, not to whoever gave it, and only when a
 * founder gave it. A task someone adds for themselves says nothing.
 * @param type "INSERT" for a new task, "UPDATE" when the people on it changed.
 * @param record The task row.
 * @param old The row before the change, for an update.
 * @returns How many phones were told.
 */
async function taskAssigned(type: string, record: Record<string, unknown>, old: Record<string, unknown> | null): Promise<number> {
  const by = text(record.assigned_by);
  const before = type === "UPDATE" ? names(old?.assignee) : [];
  const given = names(record.assignee).filter((n) => !before.some((b) => same(b, n)) && !same(n, by));
  if (!given.length || !(await isFounder(by))) return 0;
  const due = text(record.deadline);
  const title = text(record.title) || "A task";
  return notify({ kind: "task_assigned", title: `${by} gave ${listed(given)} a task`, body: due ? `${title}. Due ${due}.` : title, only: given, except: by, url: "/app?go=tasks", tag: `task-${String(record.todo_id ?? "")}` });
}

/**
 * Handles one thing the database reported.
 * @param e The event as the database sent it.
 * @returns How many phones were told.
 */
export async function handleTableEvent(e: TableEvent): Promise<number> {
  const record = e.record;
  if (!record || (e.type !== "INSERT" && e.type !== "UPDATE")) return 0;

  if (e.table === "cwa_chat" || e.table === "cwa_dm_chat") return e.type === "INSERT" ? chatMessage(e.table, record) : 0;
  if (e.table === "cwa_todos") return taskAssigned(e.type, record, e.old_record ?? null);

  if (e.table === "client_accounts") {
    if (e.type !== "INSERT") return 0;
    const contact = text(record.contact_name);
    return notify({ kind: "client_added", title: `New client: ${text(record.name) || "unnamed"}`, body: contact ? `Contact: ${contact}.` : undefined, clientId: text(record.id) || null, url: "/app?go=clients", tag: `client-${text(record.id)}` });
  }

  if (e.table === "invoices") {
    const id = Number(record.invoice_id);
    if (!Number.isFinite(id)) return 0;
    const who = text(record.client_name) || "a client";
    const amount = Number(record.outcome ?? record.subtotal ?? 0);
    const clientId = text(record.client_account_id) || null;
    if (e.type === "INSERT") {
      // The Friday run announces its own invoices once they are emailed.
      if (text(record.note).startsWith("Billed automatically")) return 0;
      return notify({ kind: "invoice_created", title: `Invoice #${id} made for ${who}: ${usd(amount)}`, body: text(record.invoice_title) || undefined, clientId, invoiceId: id, url: "/app?go=money" });
    }
    if (record.status === "paid" && e.old_record?.status !== "paid") {
      // A Stripe payment says so itself a moment after marking the invoice. Wait for it, then say it only if it has not been said.
      await new Promise((done) => setTimeout(done, PAID_WAIT_MS));
      const via = text(record.paid_via);
      return notify({ kind: "invoice_paid", title: `${who} paid invoice #${id}: ${usd(amount)}`, body: via ? `Marked paid, by ${via}.` : "Marked paid.", clientId, invoiceId: id, url: "/app?go=money" });
    }
  }
  return 0;
}

/** How long a paid invoice waits for Stripe's own notification before the database's one is sent. Zero in tests. */
const PAID_WAIT_MS = process.env.NODE_ENV === "test" ? 0 : 2500;
