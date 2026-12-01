/**
 * Tasks: yours or everyone's, with the open ones first. Each says what it is for: a client, one of a
 * client's projects, or the company. A task can be ticked off here, and a new one can be given to yourself
 * or to someone else, which is what sends them a notification.
 */

"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { getAppSupabase } from "@/lib/appSupabase";
import { Card, Empty, Glyph, label, localDay, type GlyphName } from "./kit";
import { dueAt, isMine, placeOf, type Client, type Data, type Me, type Project, type Task } from "./data";

const PRIORITY: Record<string, { glyph: GlyphName; tone: string; order: number; word: string }> = {
  high: { glyph: "up", tone: "text-red-500", order: 3, word: "High priority" },
  medium: { glyph: "flat", tone: "text-neutral-500", order: 2, word: "Medium priority" },
  low: { glyph: "down", tone: "text-neutral-600", order: 1, word: "Low priority" },
};

/**
 * A task's deadline in a few words, and whether it has passed.
 * @param t The task.
 */
function dueText(t: Task): { text: string; late: boolean } {
  const d = dueAt(t);
  if (!d) return { text: (t.deadline ?? "").trim(), late: false };
  const today = localDay(new Date());
  const day = localDay(d);
  if (day === today) return { text: "Due today", late: false };
  if (day < today) return { text: `Was due ${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`, late: true };
  return { text: `Due ${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`, late: false };
}

/**
 * One task as a row: a box to tick it off, its title, its priority, who it is for and when it is due.
 * @param task The task.
 * @param me The signed-in person.
 * @param onChanged Called after the task was changed, to read the list again.
 * @param showPeople True to say who the task is for, in the list of everyone's tasks.
 * @param place What the task is for ("Company", or the client and project). Left out to say nothing.
 */
export function TaskRow({ task, me, onChanged, showPeople = false, place = "" }: { task: Task; me: Me; onChanged: () => void; showPeople?: boolean; place?: string }) {
  const supabase = getAppSupabase();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const done = task.status === "done";
  const p = PRIORITY[(task.priority ?? "medium").toLowerCase()] ?? PRIORITY.medium;
  const due = dueText(task);
  /** Ticks the task off, or puts it back. */
  const toggle = async () => {
    setBusy(true);
    setError("");
    const { error: failed } = await supabase.from("cwa_todos").update(done ? { status: "to-do", completed_at: null } : { status: "done", completed_at: new Date().toISOString() }).eq("todo_id", task.todo_id);
    setBusy(false);
    if (failed) return setError(failed.message);
    onChanged();
  };
  const from = task.assigned_by && task.assigned_by.toLowerCase() !== me.username.toLowerCase() ? `from ${task.assigned_by}` : "";
  const people = showPeople ? (task.assignee ?? []).join(", ") : "";
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <button type="button" role="checkbox" aria-checked={done} aria-label={done ? `Reopen ${task.title}` : `Mark ${task.title} done`} disabled={busy} onClick={() => void toggle()} className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border ${done ? "border-neutral-600 bg-neutral-800 text-white" : "border-neutral-600 text-transparent hover:border-white"} disabled:opacity-50`}>
        <Glyph name="check" size={12} />
      </button>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm leading-snug ${done ? "text-neutral-500 line-through" : "text-white"}`}>{task.title}</span>
        {(due.text || from || people || place) && (
          <span className="mt-0.5 block text-xs text-neutral-500">
            {[due.text && !done ? due.text : "", place, people, from].filter(Boolean).map((part, i) => (
              <span key={part} className={i === 0 && due.late && !done ? "text-amber-400" : ""}>
                {i > 0 ? " · " : ""}
                {part}
              </span>
            ))}
          </span>
        )}
        {error && <span role="alert" className="mt-1 block text-xs text-red-400">{error}</span>}
      </span>
      {!done && (
        <span title={p.word} className="mt-0.5">
          <Glyph name={p.glyph} className={p.tone} />
          <span className="sr-only">{p.word}</span>
        </span>
      )}
    </li>
  );
}

/**
 * The form that adds a task and gives it to someone.
 * @param me The signed-in person.
 * @param clients Every client, for choosing what the task is for.
 * @param projects Every project, listed under its client.
 * @param onAdded Called once the task is saved.
 */
function AddTask({ me, clients, projects, onAdded }: { me: Me; clients: Client[]; projects: Project[]; onAdded: () => void }) {
  const supabase = getAppSupabase();
  const [people, setPeople] = useState<string[]>([me.username]);
  const [title, setTitle] = useState("");
  const [to, setTo] = useState(me.username);
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState("medium");
  // What the task is for: "" for the company, a client's id, or "<client>/<project>".
  const [place, setPlace] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void supabase
      .from("employee")
      .select("username")
      .then(({ data }) => {
        const names = [...new Set(((data ?? []) as { username: string | null }[]).map((e) => (e.username ?? "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        if (names.length) setPeople(names.includes(me.username) ? names : [me.username, ...names]);
      });
  }, [supabase, me.username]);
  /**
   * Saves the task, with the same columns the desktop app writes.
   * @param e The form's submit event.
   */
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    if (!text) return;
    setBusy(true);
    setError("");
    const [clientId, projectId] = place.split("/");
    // The client and project are only sent for a client task, so a company task saves on any database.
    const { error: failed } = await supabase.from("cwa_todos").insert({ title: text, description: "", label: clientId ? "Client" : "Personal", status: "to-do", priority, priorityOrder: PRIORITY[priority].order, assignee: [to], deadline: due, company: "CodeWithAli", assigned_by: me.username, completed_at: null, ...(clientId ? { client_id: clientId, ...(projectId ? { client_project_id: projectId } : {}) } : {}) });
    setBusy(false);
    if (failed) return setError(/client_id|client_project_id/.test(failed.message) ? "Tasks can't be given a client yet. Run migrations/tasks_01_clients.sql in Supabase." : failed.message);
    setTitle("");
    setDue("");
    onAdded();
  };
  const field = "h-11 border border-neutral-800 bg-black px-3 text-base text-white outline-none focus:border-red-700";
  return (
    <form onSubmit={add} className="grid grid-cols-2 gap-2 lg:grid-cols-[minmax(0,1fr)_13rem_11rem_8rem_10rem_auto]">
      <input aria-label="New task" placeholder="Add a task" value={title} onChange={(e) => setTitle(e.target.value)} className={`${field} col-span-2 lg:col-span-1`} />
      <select aria-label="What it is for" value={place} onChange={(e) => setPlace(e.target.value)} className={`${field} col-span-2 lg:col-span-1`}>
        <option value="">Company (not for a client)</option>
        {clients.map((c) => [
          <option key={c.id} value={c.id}>
            {c.name}
          </option>,
          ...projects
            .filter((p) => p.client_id === c.id && p.status !== "done")
            .map((p) => (
              <option key={p.id} value={`${c.id}/${p.id}`}>
                {c.name} · {p.name}
              </option>
            )),
        ])}
      </select>
      <select aria-label="Give it to" value={to} onChange={(e) => setTo(e.target.value)} className={field}>
        {people.map((p) => (
          <option key={p} value={p}>
            {p === me.username ? `Me (${p})` : p}
          </option>
        ))}
      </select>
      <select aria-label="Priority" value={priority} onChange={(e) => setPriority(e.target.value)} className={field}>
        <option value="high">High</option>
        <option value="medium">Medium</option>
        <option value="low">Low</option>
      </select>
      <input aria-label="Due date" type="date" value={due} onChange={(e) => setDue(e.target.value)} className={`${field} [color-scheme:dark]`} />
      <button type="submit" disabled={busy || !title.trim()} className="flex h-11 items-center justify-center gap-2 bg-red-700 px-5 text-sm font-semibold text-white disabled:opacity-40">
        <Glyph name="plus" />
        Add
      </button>
      {error && <p role="alert" className="col-span-2 text-sm text-red-400 lg:col-span-6">{error}</p>}
    </form>
  );
}

/**
 * The Tasks section.
 * @param me The signed-in person.
 * @param data Everything read from the database.
 */
export function Tasks({ me, data }: { me: Me; data: Data }) {
  const [whose, setWhose] = useState<"mine" | "all">("mine");
  const shown = useMemo(() => data.tasks.filter((t) => whose === "all" || isMine(t, me.username)), [data.tasks, whose, me.username]);
  /**
   * Orders open tasks: late and soonest first, then the highest priority.
   * @param a One task.
   * @param b Another.
   */
  const byUrgency = (a: Task, b: Task) => (dueAt(a)?.getTime() ?? Infinity) - (dueAt(b)?.getTime() ?? Infinity) || (PRIORITY[b.priority ?? "medium"]?.order ?? 2) - (PRIORITY[a.priority ?? "medium"]?.order ?? 2);
  const groups = [
    { name: "To do", rows: shown.filter((t) => t.status !== "done" && t.status !== "in-progress").sort(byUrgency) },
    { name: "In progress", rows: shown.filter((t) => t.status === "in-progress").sort(byUrgency) },
    { name: "Done lately", rows: shown.filter((t) => t.status === "done").sort((a, b) => (b.completed_at ?? b.created_at).localeCompare(a.completed_at ?? a.created_at)).slice(0, 8) },
  ];
  return (
    <div className="flex flex-col gap-3 p-3 lg:gap-4 lg:p-6">
      <Card>
        <AddTask me={me} clients={data.clients} projects={data.projects} onAdded={data.reload} />
      </Card>
      <div role="tablist" aria-label="Whose tasks" className="flex self-start border border-neutral-800">
        {(["mine", "all"] as const).map((w) => (
          <button key={w} type="button" role="tab" aria-selected={whose === w} onClick={() => setWhose(w)} className={`px-4 py-2 text-sm ${whose === w ? "bg-white font-semibold text-black" : "text-neutral-400"}`}>
            {w === "mine" ? "Mine" : "Everyone's"}
          </button>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-3 lg:items-start lg:gap-4">
        {groups.map((g) => (
          <Card key={g.name} flush title={`${g.name} · ${g.rows.length}`}>
            {g.rows.length === 0 ? <Empty>{g.name === "Done lately" ? "Nothing finished yet." : "Nothing here."}</Empty> : <ul className="divide-y divide-neutral-900">{g.rows.map((t) => <TaskRow key={t.todo_id} task={t} me={me} onChanged={data.reload} showPeople={whose === "all"} place={placeOf(t, data.clients, data.projects)} />)}</ul>}
          </Card>
        ))}
      </div>
      <p className={`${label} px-1 !normal-case !tracking-normal`}>Giving a task to someone else sends a notification to their phone.</p>
    </div>
  );
}
