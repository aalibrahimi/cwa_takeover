/**
 * Chat: the General channel and your direct messages, with pictures. The list shows each conversation's last message. On a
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
  image_urls?: string[] | null;
}
/** A picture chosen but not sent yet. */
interface Picked {
  id: string;
  file: File;
  preview: string;
}

/** The bucket the desktop app keeps chat attachments in. */
const CHAT_BUCKET = "chat-images";
/** The most pictures one message can carry, and the largest one allowed, as on the desktop. */
const MAX_PICTURES = 6;
const MAX_BYTES = 24 * 1024 * 1024;
const PICTURE_LINE = /^https?:\/\/\S+\.(png|jpe?g|gif|webp|avif|heic)(\?\S*)?$/i;

/**
 * The pictures in a message: the ones in its own column, and any picture address written as a line of the
 * message (the desktop app writes both, so a message survives a database without the column).
 * @param m The message.
 */
const picturesOf = (m: Message): string[] => [...new Set([...(m.image_urls ?? []), ...(m.message ?? "").split("\n").map((l) => l.trim()).filter((l) => PICTURE_LINE.test(l))])];
/**
 * A message's words with the reply marker and the picture addresses taken out.
 * @param m The message.
 */
const textOf = (m: Message): string => {
  const shown = new Set(m.image_urls ?? []);
  return (m.message ?? "")
    .replace(/\{reply:[^}]*\}/g, "")
    .split("\n")
    .filter((l) => !PICTURE_LINE.test(l.trim()) && !shown.has(l.trim()))
    .join("\n")
    .trim();
};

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
 * One conversation: its last 80 messages with their pictures, new ones as they arrive, and a box to reply
 * with words, pictures or both. Pictures can be chosen, or pasted on a computer.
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
  const [picked, setPicked] = useState<Picked[]>([]);
  const end = useRef<HTMLDivElement>(null);
  const chooser = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    // Every column, so a database without the pictures column still answers.
    let q = supabase.from(table).select("*").order("msg_id", { ascending: false }).limit(80);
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

  // The previews are held by the browser until they are let go.
  const held = useRef<Picked[]>([]);
  held.current = picked;
  useEffect(() => {
    return () => {
      for (const p of held.current) URL.revokeObjectURL(p.preview);
    };
  }, []);

  /**
   * Adds pictures to the message being written. Anything that is not a picture, or is too large, is left out and said.
   * @param files The files chosen, pasted or dropped.
   */
  const pick = (files: File[]) => {
    const pictures = files.filter((f) => f.type.startsWith("image/"));
    const fits = pictures.filter((f) => f.size <= MAX_BYTES);
    const room = Math.max(0, MAX_PICTURES - picked.length);
    const taken = fits.slice(0, room);
    const notes: string[] = [];
    if (pictures.length < files.length) notes.push("Only pictures can be sent from here.");
    if (fits.length < pictures.length) notes.push("A picture over 24 MB was left out.");
    if (fits.length > room) notes.push(`A message can carry ${MAX_PICTURES} pictures.`);
    setError(notes.join(" "));
    if (taken.length) setPicked((now) => [...now, ...taken.map((file) => ({ id: crypto.randomUUID(), file, preview: URL.createObjectURL(file) }))]);
  };
  /**
   * Takes a picture back out of the message being written.
   * @param id The picture.
   */
  const unpick = (id: string) =>
    setPicked((now) => {
      const gone = now.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.preview);
      return now.filter((p) => p.id !== id);
    });

  /**
   * Uploads one picture to the same place, under the same kind of name, as the desktop app.
   * @param file The picture.
   * @returns Its public address.
   * @throws When the upload is refused.
   */
  const upload = async (file: File): Promise<string> => {
    const safe = (v: string) => v.replace(/[^a-z0-9]/gi, "-").toLowerCase();
    const name = (file.name || "photo.jpg").replace(/[^a-zA-Z0-9.\-_]/g, "-").slice(0, 80);
    const key = `${safe(group)}/${safe(me.username)}-${Date.now()}-${Math.floor(Math.random() * 1e4)}-${name}`;
    const { error: failed } = await supabase.storage.from(CHAT_BUCKET).upload(key, file, { cacheControl: "3600", upsert: false, contentType: file.type || undefined });
    if (failed) throw new Error(`A picture could not be uploaded: ${failed.message}`);
    return supabase.storage.from(CHAT_BUCKET).getPublicUrl(key).data.publicUrl;
  };

  /**
   * Sends the reply: the pictures are uploaded first, then the message is written.
   * @param e The form's submit event.
   */
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text && picked.length === 0) return;
    setSending(true);
    setError("");
    try {
      const urls = await Promise.all(picked.map((p) => upload(p.file)));
      // The same row the desktop app writes: the picture addresses go in their own column and on lines of the message.
      const row: Record<string, unknown> = { sent_by: me.username, message: [text, ...urls].filter(Boolean).join("\n"), userAvatar: me.avatar, reply_to: null, reactions: {}, read_by: [me.username], company: "CodeWithAli", image_urls: urls.length ? urls : null };
      if (!general) row.dm_group = group;
      const { error: failed } = await supabase.from(table).insert(row);
      if (failed) throw new Error(failed.message);
      for (const p of picked) URL.revokeObjectURL(p.preview);
      setPicked([]);
      setDraft("");
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The message could not be sent.");
    } finally {
      setSending(false);
    }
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
              {picturesOf(m).length > 0 && (
                <span className={`mb-1 grid max-w-[85%] gap-1 lg:max-w-[60%] ${picturesOf(m).length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
                  {picturesOf(m).map((url) => (
                    <a key={url} href={url} target="_blank" rel="noreferrer" className="block border border-neutral-800 bg-neutral-950">
                      {/* eslint-disable-next-line @next/next/no-img-element -- chat pictures come from storage at any size; the plain element keeps their own shape */}
                      <img src={url} alt={`Picture from ${m.sent_by}`} loading="lazy" onLoad={() => end.current?.scrollIntoView({ block: "end" })} className="max-h-72 w-full object-cover" />
                    </a>
                  ))}
                </span>
              )}
              {(textOf(m) || picturesOf(m).length === 0) && <span className={`max-w-[85%] whitespace-pre-wrap break-words px-3 py-2 text-[15px] leading-snug lg:max-w-[60%] ${mine ? "bg-red-900/50 text-white" : "bg-neutral-900 text-neutral-100"}`}>{textOf(m) || "[attachment]"}</span>}
            </div>
          );
        })}
        <div ref={end} />
      </div>
      {error && <p role="alert" className="px-4 pb-2 text-sm text-red-400">{error}</p>}
      {picked.length > 0 && (
        <ul aria-label="Pictures to send" className="flex gap-2 overflow-x-auto border-t border-neutral-900 px-3 pt-3">
          {picked.map((p) => (
            <li key={p.id} className="relative h-20 w-20 shrink-0 border border-neutral-800">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local preview of a file not uploaded yet */}
              <img src={p.preview} alt={p.file.name || "Picture to send"} className="h-full w-full object-cover" />
              <button type="button" aria-label={`Remove ${p.file.name || "picture"}`} disabled={sending} onClick={() => unpick(p.id)} className="absolute right-0 top-0 flex h-6 w-6 items-center justify-center bg-black/80 text-white">
                <Glyph name="close" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={send} className="flex items-end gap-2 border-t border-neutral-900 px-3 py-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
        <input
          ref={chooser}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            pick([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <button type="button" aria-label="Add pictures" disabled={sending || picked.length >= MAX_PICTURES} onClick={() => chooser.current?.click()} className="flex h-11 w-11 shrink-0 items-center justify-center border border-neutral-800 text-neutral-300 hover:text-white disabled:opacity-40">
          <Glyph name="picture" size={17} />
        </button>
        <textarea
          aria-label="Message"
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            // A picture on the clipboard is added to the message; pasted words go in as usual.
            const files = [...e.clipboardData.files];
            if (files.length) {
              e.preventDefault();
              pick(files);
            }
          }}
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
        <button type="submit" disabled={sending || (!draft.trim() && picked.length === 0)} className="h-11 bg-red-700 px-4 text-sm font-semibold text-white disabled:opacity-40">
          {sending ? "Sending" : "Send"}
        </button>
      </form>
    </div>
  );
}
