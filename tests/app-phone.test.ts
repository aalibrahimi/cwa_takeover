import { describe, expect, it } from "bun:test";
import { byUrgency, chatTitle, type Task } from "../src/app/app/data";

/**
 * A task with only what ordering reads.
 * @param title Its name.
 * @param deadline Its deadline as kept, or empty.
 * @param priority Its priority.
 */
const task = (title: string, deadline: string, priority = "medium") => ({ title, deadline, priority }) as unknown as Task;

describe("the phone app", () => {
  it("lists open tasks soonest first, undated last, and the higher priority first on the same day", () => {
    const rows = [task("January", "2027-01-09T07:59:00.000Z"), task("No date", ""), task("Monday, low", "2026-12-15T07:59:00.000Z", "low"), task("Sunday", "2026-12-14T07:59:00.000Z"), task("Monday, high", "2026-12-15T07:59:00.000Z", "high")];
    expect(rows.sort(byUrgency).map((t) => t.title)).toEqual(["Sunday", "Monday, high", "Monday, low", "January", "No date"]);
  });
  it("names a direct message by the other person, and leaves channels as they are", () => {
    expect(chatTitle("dm::Ali::Sem", "Ali")).toBe("Sem");
    expect(chatTitle("dm::blazehp::Ali", "ali")).toBe("blazehp");
    expect(chatTitle("General", "Ali")).toBe("General");
    expect(chatTitle("#Roadmap Features", "Ali")).toBe("#Roadmap Features");
    expect(chatTitle("The SOC 2 Readiness Track", "Ali")).toBe("The SOC 2 Readiness Track");
  });
});
