/**
 * Chat: the General channel and your direct messages. The list shows each conversation's last message. On a
 * wide screen the list and the open conversation sit side by side; on a phone the conversation takes the screen.
 */

"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { getAppSupabase } from "@/lib/appSupabase";
import { Glyph, when } from "./kit";
import type { Me } from "./data";

interface Message {
  msg_id: number;
  sent_by: string;
  created_at: string;
  message: string;
  dm_group?: string | null;
}

/**
 * A chat message as plain words: the reply marker is dropped, and a line that is only a picture's address reads as "[image]".
 * @param raw The stored message.
 */
const words = (raw: string) =>
  (raw ?? "")
    .replace(/\{reply:[^}]*\}/g, "")
    .split("\n")
    .map((l) => (/^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(l.trim()) ? "[image]" : l))
    .join("\n")
    .trim();

/**
 * A conversation's name as the reader sees it: "General", or the other people in a direct message.
 * @param group The stored name.
 * @param me The reader's username, left out of the name.
 */
const titleOf = (group: string, me: string) => (group === "General" ? "General" : group.split(/[-_,]/).filter((n) => n.trim() && n.trim().toLowerCase() !== me.toLowerCase()).join(", ") || group);

/**
 * The Chat section.
 * @param me The signed-in person.
 * @param open The conversation that is open, or null for none.
 * @param onOpen Opens a conversation, or closes it with null.
 */
export function Chat({ me, open, onOpen }: { me: Me; open: string | null; onOpen: (group: string | null) => void }) {
  const supabase = getAppSupabase();
  const [groups, setGroups] = useState<string[]>([]);
  const [last, setLast] = useState<Record<string, Message>>({});
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const mine = await supabase.from("dm_groups").select("name").contains("subscribers", [me.username]);
    if (mine.error) setError(mine.error.message);
    const names = ((mine.data ?? []) as { name: string }[]).map((g) => g.name);
    setGroups(names);
    const [general, direct] = await Promise.all([
      supabase.from("cwa_chat").select("msg_id, sent_by, created_at, message").order("msg_id", { ascending: false }).limit(1),
      names.length ? supabase.from("cwa_dm_chat").select("msg_id, sent_by, created_at, message, dm_group").in("dm_group", names).order("msg_id", { ascending: false }).limit(200) : Promise.resolve({ data: [] as Message[], error: null }),
    ]);
    const latest: Record<string, Message> = {};
    const first = ((general.data ?? []) as Message[])[0];
    if (first) latest.General = first;
    for (const m of (direct.data ?? []) as Message[]) if (m.dm_group && !latest[m.dm_group]) latest[m.dm_group] = m;
    setLast(latest);
  }, [supabase, me.username]);

  useEffect(() => {
    void load();
    const channel = supabase.channel("phone-chat-list");
    for (const table of ["cwa_chat", "cwa_dm_chat"]) channel.on("postgres_changes", { event: "INSERT", schema: "public", table }, () => void load());
    channel.subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [supabase, load]);

  // The busiest conversation first.
  const all = ["General", ...groups].sort((a, b) => (last[b]?.created_at ?? "").localeCompare(last[a]?.created_at ?? ""));
  return (
    <div className="flex h-full min-h-0 lg:p-6">
      <div className="flex min-h-0 w-full border-neutral-800 lg:border">
        <aside className={`min-h-0 w-full flex-col overflow-y-auto lg:flex lg:w-80 lg:shrink-0 lg:border-r lg:border-neutral-800 ${open ? "hidden" : "flex"}`}>
          {error && <p role="alert" className="px-4 py-3 text-sm text-red-400">{error}</p>}
          <ul className="divide-y divide-neutral-900">
            {all.map((g) => {
              const m = last[g];
              return (
                <li key={g}>
                  <button type="button" aria-current={open === g ? "true" : undefined} onClick={() => onOpen(g)} className={`flex w-full flex-col gap-1 px-4 py-3.5 text-left ${open === g ? "bg-neutral-900" : "hover:bg-neutral-900/60"}`}>
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-[15px] font-medium text-white">{titleOf(g, me.username)}</span>
                      <span className="shrink-0 text-xs text-neutral-600">{m ? when(m.created_at) : ""}</span>
                    </span>
                    <span className="truncate text-sm text-neutral-500">{m ? `${m.sent_by.toLowerCase() === me.username.toLowerCase() ? "You" : m.sent_by}: ${words(m.message).replace(/\s+/g, " ") || "[attachment]"}` : "No messages yet"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
        <div className={`min-h-0 min-w-0 flex-1 flex-col lg:flex ${open ? "flex" : "hidden"}`}>
          {open ? <Conversation key={open} me={me} group={open} onBack={() => onOpen(null)} /> : <p className="m-auto px-6 text-sm text-neutral-500">Pick a conversation.</p>}
        </div>
      </div>
    </div>
  );
}

/**
 * One conversation: its last 80 messages, new ones as they arrive, and a box to reply.
 * @param me The signed-in person.
 * @param group "General", or a direct-message group's name.
 * @param onBack Goes back to the list.
 */
function Conversation({ me, group, onBack }: { me: Me; group: string; onBack: () => void }) {
  const supabase = getAppSupabase();
  const general = group === "General";
  const table = general ? "cwa_chat" : "cwa_dm_chat";
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    let q = supabase.from(table).select("msg_id, sent_by, created_at, message").order("msg_id", { ascending: false }).limit(80);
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
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [supabase, table, group, load]);

  const count = messages?.length ?? 0;
  useEffect(() => {
    // Braces on purpose: scrollIntoView can hand back a promise, and an effect must not return one.
    end.current?.scrollIntoView({ block: "end" });
  }, [count]);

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
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-neutral-900 px-3 py-3">
        <button type="button" aria-label="Back to conversations" onClick={onBack} className="flex h-8 w-8 items-center justify-center text-neutral-400 lg:hidden">
          <Glyph name="back" size={16} />
        </button>
        <span className="truncate text-[15px] font-semibold text-white lg:px-1">{titleOf(group, me.username)}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {messages === null && !error && <p className="text-sm text-neutral-500">Loading</p>}
        {messages?.length === 0 && <p className="text-sm text-neutral-500">No messages here yet.</p>}
        {(messages ?? []).map((m, i) => {
          const mine = m.sent_by.toLowerCase() === me.username.toLowerCase();
          const sameAsLast = i > 0 && messages![i - 1].sent_by === m.sent_by;
          return (
            <div key={m.msg_id} className={`flex flex-col ${mine ? "items-end" : "items-start"} ${sameAsLast ? "mt-1" : "mt-4 first:mt-0"}`}>
              {!sameAsLast && (
                <span className="mb-1 text-[11px] text-neutral-600">
                  {mine ? "" : `${m.sent_by} · `}
                  {when(m.created_at)}
                </span>
              )}
              <span className={`max-w-[85%] whitespace-pre-wrap break-words px-3 py-2 text-[15px] leading-snug lg:max-w-[60%] ${mine ? "bg-red-900/50 text-white" : "bg-neutral-900 text-neutral-100"}`}>{words(m.message) || "[attachment]"}</span>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      {error && <p role="alert" className="px-4 pb-2 text-sm text-red-400">{error}</p>}
      <form onSubmit={send} className="flex items-end gap-2 border-t border-neutral-900 px-3 py-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
        <textarea
          aria-label="Message"
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends on a keyboard; Shift and Enter makes a new line.
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="Message"
          className="max-h-32 min-h-11 flex-1 resize-none border border-neutral-800 bg-neutral-950 px-3 py-2.5 text-base text-white outline-none focus:border-red-700"
        />
        <button type="submit" disabled={sending || !draft.trim()} className="h-11 bg-red-700 px-4 text-sm font-semibold text-white disabled:opacity-40">
          Send
        </button>
      </form>
    </div>
  );
}
