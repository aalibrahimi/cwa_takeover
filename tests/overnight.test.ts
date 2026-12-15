import { describe, expect, test } from "bun:test";
import { claudeLine, jobName, jobsLine, overnightOf, plainSummary, type JobRun } from "../src/lib/overnight";

const since = new Date("2026-12-14T15:30:00Z");
const run = (job: string, ok: boolean, ran_at: string, summary = "Nothing to do"): JobRun => ({ job, ok, summary, ran_at });

describe("what ran overnight", () => {
  test("a job is named in words, and an unknown one keeps its own name", () => {
    expect(jobName("leads-send")).toBe("Sending outreach");
    expect(jobName("nightly-backup")).toBe("Nightly backup");
  });
  test("a failed run's raw answer never reaches the screen", () => {
    expect(plainSummary('Gmail did not answer: Token refresh failed: 400 {\n  "error": "invalid_grant"\n}')).toBe("Gmail did not answer: Token refresh failed: 400");
    expect(plainSummary(null)).toBe("");
    expect(plainSummary("x".repeat(300)).length).toBe(140);
  });
  test("each job shows once, with how many times it ran, newest first", () => {
    const o = overnightOf([run("widgets", true, "2026-12-15T08:00:00Z", "4 sources read"), run("widgets", true, "2026-12-15T08:15:00Z", "4 sources read"), run("leads-find", true, "2026-12-15T13:00:00Z", "3 to call")], [], since);
    expect(o.failed).toEqual([]);
    expect(o.ran.map((j) => [j.job, j.runs, j.said])).toEqual([["leads-find", 1, "3 to call"], ["widgets", 2, "4 sources read"]]);
  });
  test("a job with a failed run is failed, shows what the failure said, and says when it has run fine since", () => {
    const o = overnightOf([run("widgets", true, "2026-12-15T09:00:00Z"), run("widgets", false, "2026-12-15T08:00:00Z", "Stripe did not answer"), run("receipts", false, "2026-12-15T14:00:00Z", "Gmail did not answer")], [], since);
    expect(o.failed.map((j) => [j.job, j.said, j.recovered])).toEqual([["receipts", "Gmail did not answer", false], ["widgets", "Stripe did not answer", true]]);
    expect(o.ran).toEqual([]);
  });
  test("anything before the window is left out", () => {
    const o = overnightOf([run("receipts", false, "2026-12-14T14:00:00Z")], [{ title: "Old work", at: "2026-12-14T10:00:00Z" }, { title: "New work", at: "2026-12-15T04:00:00Z" }, { title: "No date", at: "" }], since);
    expect(o.failed).toEqual([]);
    expect(o.claude.map((c) => c.title)).toEqual(["New work"]);
  });
  test("the jobs in one sentence", () => {
    expect(jobsLine(overnightOf([], [], since))).toBe("No job has recorded a run since yesterday.");
    expect(jobsLine(overnightOf([run("widgets", true, "2026-12-15T08:00:00Z")], [], since))).toBe("Reading the outside sources ran.");
    expect(jobsLine(overnightOf([run("widgets", true, "2026-12-15T08:00:00Z"), run("receipts", true, "2026-12-15T14:00:00Z")], [], since))).toBe("All 2 jobs ran.");
    expect(jobsLine(overnightOf([run("widgets", true, "2026-12-15T08:00:00Z"), run("receipts", false, "2026-12-15T14:00:00Z")], [], since))).toBe("1 other job ran.");
    expect(jobsLine(overnightOf([run("receipts", false, "2026-12-15T14:00:00Z")], [], since))).toBe("");
  });
  test("Claude's work in one sentence names the newest piece", () => {
    expect(claudeLine(overnightOf([], [], since))).toBe("");
    expect(claudeLine(overnightOf([], [{ title: "Money shows which card pays.", at: "2026-12-15T02:00:00Z" }], since))).toBe("Claude finished one thing: Money shows which card pays.");
    expect(claudeLine(overnightOf([], [{ title: "First", at: "2026-12-15T02:00:00Z" }, { title: "Second", at: "2026-12-15T04:00:00Z" }], since))).toBe("Claude finished 2 things, the last: Second.");
  });
});
