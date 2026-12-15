import { describe, expect, test } from "bun:test";
import { DAILY_CAP, HELD_NOTE, approvals, readyToday, since, type AskLead, type AskNote, type AskPost, type AskPush } from "../src/lib/approvals";
import { DAILY_CAP as SEND_CAP, HELD } from "../src/lib/outreach";

const now = new Date("2026-12-15T20:00:00Z");
let n = 0;
const lead = (over: Partial<AskLead>): AskLead => ({ id: `l${++n}`, created_at: "2026-12-13T13:00:00Z", kind: "lead", stage: "drafted", business: "Spartan Junk Removal", contact_name: null, email: "hello@example.com", do_not_contact: false, notes: null, draft_subject: "Quote requests on your site", draft_body: "Hello.", follow_subject: null, follow_body: null, sent_at: null, follow_sent_at: null, ...over });
const post = (over: Partial<AskPost>): AskPost => ({ id: `p${++n}`, created_at: "2026-12-09T01:44:00Z", title: "A post", caption: "First line.\n\nSecond.", status: "draft", ...over });
const push = (over: Partial<AskPush>): AskPush => ({ id: `k${++n}`, created_at: "2026-12-14T10:00:00Z", project: "cwa-takeover", key: "SOME_KEY", status: "requested", requested_by: "claude", note: null, ...over });
const note = (over: Partial<AskNote>): AskNote => ({ id: `n${++n}`, created_at: "2026-12-14T08:00:00Z", kind: "waiting", title: "Reconnect Gmail", detail: "Google refused the sign-in.", done_at: null, ...over });
const none = { leads: [], auto: true, posts: [], pushes: [], notes: [], now };

describe("what waits on a yes, on the phone", () => {
  test("the copied words and numbers are the ones sending uses", () => {
    expect(HELD_NOTE).toBe(HELD);
    expect(DAILY_CAP).toBe(SEND_CAP);
  });
  test("is empty when nothing waits", () => {
    expect(approvals(none)).toEqual({ groups: [], total: 0, oldest: null });
  });
  test("leaves drafts out while sending by itself is on, and lists today's batch, oldest first, when it is off", () => {
    const leads = [lead({ id: "a" }), lead({ id: "b", created_at: "2026-12-12T13:00:00Z" })];
    expect(approvals({ ...none, leads, auto: true }).total).toBe(0);
    const off = approvals({ ...none, leads, auto: false });
    expect(off.groups.map((g) => [g.key, g.answer])).toEqual([["emails", "outreach"]]);
    expect(off.groups[0].asks.map((a) => a.id)).toEqual(["b", "a"]);
  });
  test("a day's batch stops at the cap, counts what already went out, and puts a due follow-up first", () => {
    const many = Array.from({ length: 8 }, (_, i) => lead({ id: `m${i}`, created_at: `2026-12-1${i % 4}T13:00:00Z` }));
    expect(readyToday(many, now)).toHaveLength(DAILY_CAP);
    expect(readyToday([...many, lead({ stage: "sent", sent_at: "2026-12-15T17:30:00Z" }), lead({ stage: "sent", sent_at: "2026-12-15T17:31:00Z" })], now)).toHaveLength(DAILY_CAP - 2);
    const due = lead({ id: "f", stage: "sent", sent_at: "2026-12-10T17:30:00Z", follow_body: "Following up." });
    const early = lead({ id: "e", stage: "sent", sent_at: "2026-12-13T17:30:00Z", follow_body: "Following up." });
    const got = readyToday([lead({ id: "d" }), early, due], now);
    expect(got.map((b) => [b.lead.id, b.kind, b.subject])).toEqual([["f", "follow", "Re: Quote requests on your site"], ["d", "first", "Quote requests on your site"]]);
  });
  test("always lists a held draft, once, with the reason and no prefix", () => {
    const leads = [lead({ id: "h", notes: "Held, not sent: it names a tool the site does not use." }), lead({ id: "ok" })];
    for (const auto of [true, false]) {
      const got = approvals({ ...none, leads, auto });
      const held = got.groups.find((g) => g.key === "held")!;
      expect(held.tone).toBe("stopped");
      expect(held.asks).toEqual([{ id: "h", title: "Spartan Junk Removal", detail: "it names a tool the site does not use", at: "2026-12-13T13:00:00Z" }]);
      expect(got.groups.flatMap((g) => g.asks).filter((a) => a.id === "h")).toHaveLength(1);
    }
  });
  test("never lists a lead that cannot be written to", () => {
    const leads = [lead({ email: null }), lead({ do_not_contact: true }), lead({ kind: "spam" })];
    expect(approvals({ ...none, leads, auto: false }).total).toBe(0);
  });
  test("a key waits only while a founder has to paste it", () => {
    const pushes = [push({ id: "paste", note: " For the receipts job. " }), push({ id: "recipe", recipe: "b2b-signing-secret" }), push({ id: "plain", plain_value: "on" }), push({ id: "set", status: "done" })];
    const got = approvals({ ...none, pushes });
    expect(got.groups.map((g) => [g.key, g.answer])).toEqual([["keys", "desktop"]]);
    expect(got.groups[0].asks).toEqual([{ id: "paste", title: "SOME_KEY on cwa-takeover", detail: "For the receipts job.", at: "2026-12-14T10:00:00Z" }]);
    expect(approvals({ ...none, pushes: [push({ requested_by: "claude" })] }).groups[0].asks[0].detail).toBe("Asked for by Claude");
  });
  test("Claude's steps are ticked in place: only waiting ones not yet dealt with, the longest wait on top", () => {
    const notes = [note({ id: "new", created_at: "2026-12-15T08:00:00Z" }), note({ id: "old", created_at: "2026-12-12T08:00:00Z", detail: null }), note({ id: "done", done_at: "2026-12-14T09:00:00Z" }), note({ id: "did", kind: "did" }), note({ id: "job", kind: "job" })];
    const got = approvals({ ...none, notes });
    expect(got.groups.map((g) => [g.key, g.answer])).toEqual([["claude", "tick"]]);
    expect(got.groups[0].asks.map((a) => [a.id, a.detail])).toEqual([["old", ""], ["new", "Google refused the sign-in."]]);
    expect(got.oldest).toBe("2026-12-12T08:00:00Z");
  });
  test("draft posts go to their own page's group, a held clip loses the word, and a post with no caption still shows", () => {
    const posts = [post({ id: "studio" }), post({ id: "clip", account: "clips", title: "Cora, the full walkthrough (held)", caption: null }), post({ id: "queued", status: "approved" }), post({ id: "out", status: "published" })];
    const got = approvals({ ...none, posts });
    expect(got.groups.map((g) => [g.key, g.name, g.answer])).toEqual([["posts", "Posts for Atlas Studio", "desktop"], ["clips", "Clips for The Quick Cut", "desktop"]]);
    expect(got.groups[0].asks).toEqual([{ id: "studio", title: "A post", detail: "First line.", at: "2026-12-09T01:44:00Z" }]);
    expect(got.groups[1].asks).toEqual([{ id: "clip", title: "Cora, the full walkthrough", detail: "", at: "2026-12-09T01:44:00Z" }]);
  });
  test("the total is every ask, stopped things come first, and the oldest is found across groups", () => {
    const got = approvals({ ...none, auto: false, leads: [lead({ id: "h", notes: "Held, not sent: no address on the page." }), lead({ id: "r" })], pushes: [push({})], notes: [note({})], posts: [post({}), post({ account: "clips" })] });
    expect(got.groups.map((g) => g.key)).toEqual(["held", "emails", "keys", "claude", "posts", "clips"]);
    expect(got.total).toBe(6);
    expect(got.oldest).toBe("2026-12-09T01:44:00Z");
  });
  test("a wait is said in a few words", () => {
    expect(since("2026-12-15T19:59:30Z", now)).toBe("just now");
    expect(since("2026-12-15T19:20:00Z", now)).toBe("40 min ago");
    expect(since("2026-12-15T15:00:00Z", now)).toBe("5h ago");
    expect(since("2026-12-14T18:00:00Z", now)).toBe("yesterday");
    expect(since("2026-12-12T20:00:00Z", now)).toBe("3 days ago");
  });
});
