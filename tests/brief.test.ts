import { describe, expect, test } from "bun:test";
import { briefWords } from "../src/lib/brief";
import type { Widget } from "../src/lib/widgets/types";

const w = (title: string, status: Widget["status"]): Widget => ({ title, figure: "", caption: "", line: [], rows: [], status, note: "" });

describe("the morning brief", () => {
  test("a quiet morning says so", () => {
    expect(briefWords(0, 0, 0, [w("Sites", "ok")], []).body).toBe("Nothing is due and nothing is waiting on you. Everything that runs by itself ran.");
  });
  test("it counts what is due, to call and to read", () => {
    expect(briefWords(3, 1, 2, [], []).body.startsWith("3 tasks due or late, 1 lead to call, 2 drafts to read.")).toBe(true);
  });
  test("a source that does not answer and a failed job are named", () => {
    const body = briefWords(0, 0, 0, [w("Sites", "bad"), w("Stripe", "ok"), w("Paperdesk", "waiting")], ["leads-send"]).body;
    expect(body).toContain("Not answering: Sites.");
    expect(body).toContain("Failed overnight: leads-send.");
    expect(body).not.toContain("Paperdesk");
  });
  test("it fits a notification", () => {
    expect(briefWords(120, 44, 31, Array.from({ length: 12 }, (_, i) => w(`A source with a long name ${i}`, "bad")), ["a", "b", "c"]).body.length).toBeLessThanOrEqual(220);
  });
});
