import { describe, expect, it } from "bun:test";
import { dayFromInput, matchPlaces, newTaskRow, nextPriority, parseQuick, placesFor, quickSummary, suggestQuick, takeSuggestion } from "../src/lib/quickTask";
import { readDay } from "../src/lib/taskDates";

const people = ["Ali", "blazehp", "Hanif"];
const clients = [
  { id: "c1", name: "Revora" },
  { id: "c2", name: "Northwind" },
];
const projects = [
  { id: "p9", client_id: "c1", name: "Booking API", status: "active" },
  { id: "p8", client_id: "c1", name: "Old site", status: "done" },
];
const places = placesFor(clients, projects);
// A Wednesday.
const today = new Date(2026, 11, 2, 10, 0, 0);
/**
 * Reads a line as Ali would type it on that Wednesday.
 * @param text The line.
 */
const read = (text: string) => parseQuick(text, "Ali", people, places, today);

describe("the places a phone task can be for", () => {
  it("lists the company first, then each client with its open projects", () => {
    expect(places).toEqual([
      { value: "", label: "Company" },
      { value: "c1", label: "Revora" },
      { value: "c1/p9", label: "Revora · Booking API" },
      { value: "c2", label: "Northwind" },
    ]);
  });
});

describe("a task typed on one line on the phone", () => {
  it("leaves a plain title alone", () => {
    expect(read("Fix the invoice footer")).toMatchObject({ title: "Fix the invoice footer", assignee: null, place: null, priority: null, due: null });
  });
  it("reads who, where, priority and a day from one line", () => {
    const q = read("Fix the invoice footer @han #revora ! fri");
    expect(q).toMatchObject({ title: "Fix the invoice footer", assignee: "Hanif", place: "c1", priority: "high", dueLabel: "Fri" });
    expect(q.due?.getDate()).toBe(4);
    expect(q.due?.getHours()).toBe(23);
  });
  it("takes @me as the person typing, and a project with the spaces left out", () => {
    expect(read("Call the bank @me").assignee).toBe("Ali");
    expect(read("Rate limiter #revorabooking").place).toBe("c1/p9");
    expect(matchPlaces("rev", places)[0].value).toBe("c1");
  });
  it("keeps an @ or # that matches nothing in the title", () => {
    expect(read("Email @nobody about #42")).toMatchObject({ title: "Email @nobody about #42", assignee: null, place: null });
    expect(read("Ask @! and #-")).toMatchObject({ title: "Ask @! and #-", assignee: null, place: null });
  });
  it("only reads a day as the last words, and never a line that is only a day", () => {
    expect(read("Plan friday call")).toMatchObject({ title: "Plan friday call", due: null });
    expect(read("Tomorrow")).toMatchObject({ title: "Tomorrow", due: null });
    expect(read("Ship it tomorrow").due?.getDate()).toBe(3);
    expect(read("Ship it next week")).toMatchObject({ title: "Ship it", dueLabel: "Next week" });
    expect(read("Ship it wed").due?.getDate()).toBe(9);
    expect(read("Call the bank by dec 12")).toMatchObject({ title: "Call the bank" });
  });
  it("reads low priority", () => {
    expect(read("Tidy the CRM !low")).toMatchObject({ title: "Tidy the CRM", priority: "low" });
  });
  it("reads days the way the desktop does", () => {
    expect(readDay("eom", today)?.due.getDate()).toBe(31);
    expect(readDay("12/15", today)?.due.getDate()).toBe(15);
    expect(readDay("nov 3", today)?.due.getFullYear()).toBe(2027);
    expect(readDay("footer", today)).toBeNull();
  });
});

describe("finishing a name on the phone", () => {
  it("offers people after an @ and clients after a #, never the company", () => {
    expect(suggestQuick("Fix it @h", people, places).map((s) => s.label)).toEqual(["Hanif", "blazehp"]);
    expect(suggestQuick("Fix it #no", people, places)[0]).toMatchObject({ kind: "place", label: "Northwind", insert: "#northwind" });
    expect(suggestQuick("Fix it #", people, places).map((s) => s.label)).toEqual(["Revora", "Revora · Booking API", "Northwind"]);
    expect(suggestQuick("Fix it", people, places)).toEqual([]);
  });
  it("swaps the last word for the suggestion", () => {
    expect(takeSuggestion("Fix it @h", "@hanif")).toBe("Fix it @hanif ");
  });
});

describe("the row a phone task is saved as", () => {
  it("a company task for yourself carries no client and an empty deadline", () => {
    const row = newTaskRow({ title: "  Call the bank ", to: "Ali", by: "Ali", place: "", priority: "medium", due: null });
    expect(row).toEqual({ title: "Call the bank", description: "", label: "Personal", status: "to-do", priority: "medium", priorityOrder: 2, assignee: ["Ali"], deadline: "", company: "CodeWithAli", assigned_by: "Ali", completed_at: null });
  });
  it("a client task for someone else carries the client, the project and the end of its day", () => {
    const due = new Date(2026, 11, 4, 23, 59, 0, 0);
    const row = newTaskRow({ title: "Rate limiter", to: "Hanif", by: "Ali", place: "c1/p9", priority: "high", due });
    expect(row).toMatchObject({ label: "Client", priority: "high", priorityOrder: 3, assignee: ["Hanif"], assigned_by: "Ali", client_id: "c1", client_project_id: "p9", deadline: due.toISOString() });
    expect(newTaskRow({ title: "x", to: "Ali", by: "Ali", place: "c2", priority: "low", due: null })).toMatchObject({ client_id: "c2", priorityOrder: 1 });
    expect("client_project_id" in newTaskRow({ title: "x", to: "Ali", by: "Ali", place: "c2", priority: "low", due: null })).toBe(false);
  });
});

describe("the small buttons under the line", () => {
  it("priority goes medium, high, low and round again", () => {
    expect(nextPriority("medium")).toBe("high");
    expect(nextPriority("high")).toBe("low");
    expect(nextPriority("low")).toBe("medium");
  });
  it("a day from the date box is the end of that day, and an empty box is no day", () => {
    const d = dayFromInput("2026-12-18");
    expect([d?.getFullYear(), d?.getMonth(), d?.getDate(), d?.getHours(), d?.getMinutes()]).toEqual([2026, 11, 18, 23, 59]);
    expect(dayFromInput("")).toBeNull();
    expect(dayFromInput("2026-02-31")).toBeNull();
  });
  it("says what the line will do only when it is more than a plain task", () => {
    expect(quickSummary({ to: "ali", placeLabel: "Company", isCompany: true, priority: "medium", dueLabel: null }, "Ali")).toBe("");
    expect(quickSummary({ to: "Hanif", placeLabel: "Revora", isCompany: false, priority: "high", dueLabel: "Fri" }, "Ali")).toBe("to Hanif, for Revora, high priority, due Fri");
  });
});
