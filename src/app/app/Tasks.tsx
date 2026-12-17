/**
 * Tasks: yours or everyone's, with the open ones first. Each says what it is for: a client, one of a
 * client's projects, or the company. A task is ticked off with one tap, and the tick shows at once. A new
 * one is a title and Add: who it is for, what it is for, its priority and its day are small buttons under
 * the line, or shorthand typed into it (src/lib/quickTask.ts). Giving one to someone else is what sends
 * them a notification.
 */

"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { getAppSupabase } from "@/lib/appSupabase";
import { Card, Empty, Glyph, label, localDay, type GlyphName } from "./kit";
import { dayFromInput, newTaskRow, nextPriority, parseQuick, placesFor, quickSummary, suggestQuick, takeSuggestion, type Priority } from "@/lib/quickTask";
import { dayLabel } from "@/lib/taskDates";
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
  // A tick shows at once. It is kept beside the status it was made over, so it gives way as soon as the
  // list is read again and the task's own status has moved.
  const [ticked, setTicked] = useState<{ over: string; done: boolean } | null>(null);
  const done = ticked && ticked.over === task.status ? ticked.done : task.status === "done";
  const p = PRIORITY[(task.priority ?? "medium").toLowerCase()] ?? PRIORITY.medium;
  const due = dueText(task);
  /** Ticks the task off, or puts it back. */
  const toggle = async () => {
    const next = !done;
    setBusy(true);
    setError("");
    setTicked({ over: task.status, done: next });
    const { error: failed } = await supabase.from("cwa_todos").update(next ? { status: "done", completed_at: new Date().toISOString() } : { status: "to-do", completed_at: null }).eq("todo_id", task.todo_id);
    setBusy(false);
    if (failed) {
      setTicked(null);
      return setError(`That did not save: ${failed.message}`);
    }
    onChanged();
  };
  const from = task.assigned_by && task.assigned_by.toLowerCase() !== me.username.toLowerCase() ? `from ${task.assigned_by}` : "";
  const people = showPeople ? (task.assignee ?? []).join(", ") : "";
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <button type="button" role="checkbox" aria-checked={done} aria-label={done ? `Reopen ${task.title}` : `Mark ${task.title} done`} disabled={busy} onClick={() => void toggle()} className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors duration-200 ease-out ${done ? "border-neutral-500 bg-neutral-500 text-black" : "border-neutral-600 text-transparent"} disabled:opacity-50`}>
        <Glyph name="check" size={12} />
      </button>
      <span className="min-w-0 flex-1">
        <span className={`block text-[16px] leading-snug ${done ? "text-neutral-500 line-through" : "text-white"}`}>{task.title}</span>
        {(due.text || from || people || place) && (
          <span className="mt-0.5 block text-[13px] text-neutral-500">
            {[due.text && !done ? due.text : "", place, people, from].filter(Boolean).map((part, i) => (
              <span key={part} className={i === 0 && due.late && !done ? "text-orange-400" : ""}>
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

/** Where the last "give it to" and "it is for" choices are kept on this device. */
const KEPT = { to: "takeover.addTask.to", place: "takeover.addTask.for" };

/**
 * Reads a kept choice. Empty when there is none, when the browser will not allow it, or off the browser.
 * @param key Where it is kept.
 */
function recall(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/**
 * Keeps a choice for the next task, or forgets it when it is the usual one.
 * @param key Where it is kept.
 * @param value The choice, or empty to forget it.
 */
function keep(key: string, value: string) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // A browser that refuses to keep it still adds the task.
  }
}

/**
 * The line a task is added from: a title and Add. Who it is for and what it is for are two small buttons
 * that keep their last choice on this device, so giving someone a run of tasks is choosing them once. The
 * priority and the day are for the next task only. All four can be typed into the line too.
 * @param me The signed-in person.
 * @param clients Every client, for choosing what the task is for.
 * @param projects Every project, listed under its client.
 * @param onAdded Called once the task is saved.
 * @param open True to show the small buttons from the start. Otherwise they show once the line is in use.
 */
export function AddTask({ me, clients, projects, onAdded, open = false }: { me: Me; clients: Client[]; projects: Project[]; onAdded: () => void; open?: boolean }) {
  const supabase = getAppSupabase();
  const [people, setPeople] = useState<string[]>([me.username]);
  const [text, setText] = useState("");
  const [used, setUsed] = useState(false);
  // The form only shows once a person is signed in, in the browser, so the kept choices can be read at once.
  const [keptTo, setKeptTo] = useState(() => recall(KEPT.to));
  const [keptPlace, setKeptPlace] = useState(() => recall(KEPT.place));
  // The priority and the day chosen from the buttons, for the next task only. What is typed wins over them.
  const [picked, setPicked] = useState<Priority>("medium");
  const [day, setDay] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void supabase
      .from("employee")
      .select("username")
      .then(({ data }) => {
        const names = [...new Set(((data ?? []) as { username: string | null }[]).map((e) => (e.username ?? "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        if (names.length) setPeople(names.includes(me.username) ? names : [me.username, ...names]);
      });
  }, [supabase, me.username]);

  const places = useMemo(() => placesFor(clients, projects), [clients, projects]);
  const typed = useMemo(() => parseQuick(text, me.username, people, places), [text, me.username, people, places]);
  const offers = useMemo(() => suggestQuick(text, people, places), [text, people, places]);
  // What the next task gets: what was typed into the line, else the last choice, else you and the company.
  const to = typed.assignee ?? people.find((p) => p.toLowerCase() === keptTo.toLowerCase()) ?? me.username;
  const place = typed.place ?? (places.some((p) => p.value === keptPlace) ? keptPlace : "");
  const priority: Priority = typed.priority ?? picked;
  const due = typed.due ?? dayFromInput(day);
  const dueLabel = typed.dueLabel ?? (due ? dayLabel(due) : null);
  const placeLabel = places.find((p) => p.value === place)?.label ?? "Company";
  const forMe = to.toLowerCase() === me.username.toLowerCase();
  const summary = quickSummary({ to, placeLabel, isCompany: !place, priority, dueLabel }, me.username);

  /**
   * Saves the task, and leaves the line ready for the next one.
   * @param e The form's submit event.
   */
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!typed.title || busy) return;
    setBusy(true);
    setError("");
    const { error: failed } = await supabase.from("cwa_todos").insert(newTaskRow({ title: typed.title, to, by: me.username, place, priority, due }));
    setBusy(false);
    if (failed) return setError(/client_id|client_project_id/.test(failed.message) ? "Tasks can't be given a client yet. Run migrations/tasks_01_clients.sql in Supabase." : `The task was not saved: ${failed.message}`);
    setText("");
    setPicked("medium");
    setDay("");
    onAdded();
    input.current?.focus();
  };

  const mark = PRIORITY[priority];
  // Medium priority and no date are the usual case, so those two are a glyph alone and the row stays on one line.
  const chip = "relative flex h-9 items-center justify-center gap-1.5 rounded-full px-3.5 text-sm";
  const lit = "bg-[#48484a] text-white";
  const dim = "bg-[#2c2c2e] text-neutral-300";
  const cover = "absolute inset-0 h-full w-full cursor-pointer opacity-0";
  return (
    <form onSubmit={add} className="flex flex-col gap-2">
      <div className="flex gap-2">
        <input ref={input} aria-label="New task" placeholder={forMe ? "Add a task" : `Give ${to} a task`} value={text} onChange={(e) => setText(e.target.value)} onFocus={() => setUsed(true)} enterKeyHint="done" autoComplete="off" className="h-11 min-w-0 flex-1 rounded-xl bg-[#2c2c2e] px-3.5 text-base text-white outline-none placeholder:text-neutral-500 focus:ring-2 focus:ring-rose-500/60" />
        <button type="submit" disabled={busy || !typed.title} className="flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-[15px] font-semibold text-white transition-transform duration-200 ease-out active:scale-95 disabled:opacity-40">
          <Glyph name="plus" />
          Add
        </button>
      </div>
      {(open || used || text !== "") && (
        <div className="flex flex-wrap items-center gap-2">
          <label className={`${chip} min-w-0 ${forMe ? dim : lit}`}>
            <span className="truncate">{forMe ? "Me" : to}</span>
            <Glyph name="caret" size={12} className="text-neutral-500" />
            <select
              aria-label="Give it to"
              value={to}
              onChange={(e) => {
                const next = e.target.value.toLowerCase() === me.username.toLowerCase() ? "" : e.target.value;
                setKeptTo(next);
                keep(KEPT.to, next);
              }}
              className={cover}
            >
              {people.map((p) => (
                <option key={p} value={p}>
                  {p.toLowerCase() === me.username.toLowerCase() ? `Me (${p})` : p}
                </option>
              ))}
            </select>
          </label>
          <label className={`${chip} min-w-0 max-w-[14rem] ${place ? lit : dim}`}>
            <span className="truncate">{placeLabel}</span>
            <Glyph name="caret" size={12} className="text-neutral-500" />
            <select
              aria-label="What it is for"
              value={place}
              onChange={(e) => {
                setKeptPlace(e.target.value);
                keep(KEPT.place, e.target.value);
              }}
              className={cover}
            >
              {places.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.value ? p.label : "Company (not for a client)"}
                </option>
              ))}
            </select>
          </label>
          <button type="button" aria-label={`${mark.word}. Tap to change it.`} onClick={() => setPicked(nextPriority(priority))} disabled={typed.priority !== null} className={`${chip} min-w-9 ${priority === "medium" ? dim : lit}`}>
            <Glyph name={mark.glyph} className={mark.tone} />
            {priority === "high" ? "High" : priority === "low" ? "Low" : ""}
          </button>
          <span className="flex min-w-0 items-center">
            <label className={`${chip} min-w-9 ${dueLabel ? lit : dim}`}>
              <Glyph name="calendar" className={dueLabel ? "text-white" : "text-neutral-500"} />
              {dueLabel}
              <input
                aria-label={dueLabel ? `Due ${dueLabel}. Tap to change it.` : "Due date"}
                type="date"
                value={day}
                onChange={(e) => setDay(e.target.value)}
                onClick={(e) => {
                  try {
                    e.currentTarget.showPicker?.();
                  } catch {
                    // The browser opens its own picker on the tap.
                  }
                }}
                className={`${cover} [color-scheme:dark]`}
              />
            </label>
            {day && !typed.due && (
              <button type="button" aria-label="No date" onClick={() => setDay("")} className="ml-1.5 flex h-9 w-9 items-center justify-center rounded-full bg-[#2c2c2e] text-neutral-400 hover:text-white">
                <Glyph name="close" size={12} />
              </button>
            )}
          </span>
        </div>
      )}
      {offers.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {offers.map((o) => (
            <button key={o.insert} type="button" onClick={() => { setText(takeSuggestion(text, o.insert)); input.current?.focus(); }} className="h-9 rounded-full bg-[#2c2c2e] px-3.5 text-sm text-neutral-200">
              {o.label}
            </button>
          ))}
        </div>
      ) : (
        typed.title && summary && <p className="text-xs leading-snug text-neutral-300">Adds it {summary}.</p>
      )}
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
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
        <AddTask me={me} clients={data.clients} projects={data.projects} onAdded={data.reload} open />
      </Card>
      <div role="tablist" aria-label="Whose tasks" className="flex self-stretch rounded-[10px] bg-[#1c1c1e] p-0.5 lg:self-start">
        {(["mine", "all"] as const).map((w) => (
          <button key={w} type="button" role="tab" aria-selected={whose === w} onClick={() => setWhose(w)} className={`flex-1 rounded-lg px-5 py-1.5 text-[13px] font-semibold transition-colors duration-200 ease-out ${whose === w ? "bg-[#636366] text-white" : "text-neutral-400"}`}>
            {w === "mine" ? "Mine" : "Everyone's"}
          </button>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-3 lg:items-start lg:gap-4">
        {groups.map((g) => (
          <Card key={g.name} flush title={`${g.name} · ${g.rows.length}`}>
            {g.rows.length === 0 ? <Empty>{g.name === "Done lately" ? "Nothing finished yet." : "Nothing here."}</Empty> : <ul className="divide-y divide-white/[0.08]">{g.rows.map((t) => <TaskRow key={t.todo_id} task={t} me={me} onChanged={data.reload} showPeople={whose === "all"} place={placeOf(t, data.clients, data.projects)} />)}</ul>}
          </Card>
        ))}
      </div>
      <p className={`${label} px-1 !normal-case !tracking-normal`}>Giving a task to someone else sends a notification to their phone.</p>
    </div>
  );
}
