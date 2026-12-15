import { describe, expect, test } from "bun:test";
import { briefWords } from "../src/lib/brief";
import { overnightOf, type JobRun } from "../src/lib/overnight";
import type { Widget } from "../src/lib/widgets/types";

const w = (title: string, status: Widget["status"]): Widget => ({ title, figure: "", caption: "", line: [], rows: [], status, note: "" });
const since = new Date("2026-12-14T15:30:00Z");
const run = (job: string, ok: boolean): JobRun => ({ job, ok, summary: ok ? "Nothing to do" : "It broke", ran_at: "2026-12-15T02:00:00Z" });
const quiet = overnightOf([run("widgets", true), run("receipts", true)], [], since);

describe("the morning brief", () => {
  test("a quiet morning says so, and says how many jobs ran", () => {
    expect(briefWords(0, 0, 0, [w("Sites", "ok")], quiet).body).toBe("Nothing is due and nothing is waiting on you. All 2 jobs ran.");
  });
  test("it counts what is due, to call and to read", () => {
    expect(briefWords(3, 1, 2, [], quiet).body.startsWith("3 tasks due or late, 1 lead to call, 2 drafts to read.")).toBe(true);
  });
  test("a source that does not answer and a failed job are named, in words", () => {
    const body = briefWords(0, 0, 0, [w("Sites", "bad"), w("Stripe", "ok"), w("Paperdesk", "waiting")], overnightOf([run("leads-send", false), run("widgets", true)], [], since)).body;
    expect(body).toContain("Not answering: Sites.");
    expect(body).toContain("Failed overnight: Sending outreach. 1 other job ran.");
    expect(body).not.toContain("Paperdesk");
    expect(body).not.toContain("leads-send");
  });
  test("it never claims jobs ran when none recorded a run", () => {
    expect(briefWords(0, 0, 0, [], overnightOf([], [], since)).body).toBe("Nothing is due and nothing is waiting on you. No job has recorded a run since yesterday.");
  });
  test("what Claude finished overnight is one sentence, not one a piece", () => {
    const notes = [{ title: "Money shows which card pays", at: "2026-12-15T02:00:00Z" }, { title: "Adding a task on the phone is one line", at: "2026-12-15T07:00:00Z" }];
    expect(briefWords(1, 0, 0, [], overnightOf([run("widgets", true)], notes, since)).body).toBe("1 task due or late. Reading the outside sources ran. Claude finished 2 things, the last: Adding a task on the phone is one line.");
  });
  test("it fits a notification, and a sentence that does not fit is left out whole", () => {
    const many = overnightOf(["a", "b", "c"].map((j) => run(j, false)), [{ title: "A long piece of work with a long name ".repeat(4), at: "2026-12-15T07:00:00Z" }], since);
    const body = briefWords(120, 44, 31, Array.from({ length: 12 }, (_, i) => w(`A source with a long name ${i}`, "bad")), many).body;
    expect(body.length).toBeLessThanOrEqual(220);
    expect(body).toContain("Failed overnight: A, B, C.");
    expect(body.endsWith(".")).toBe(true);
  });
});
