import { describe, expect, it } from "bun:test";
import { byUrgency, chatTitle, type Task } from "../src/app/app/data";
import { nextSend, phoneOutreach, stoppedByHand, type PhoneRow } from "../src/lib/outreach";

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

/**
 * A lead as the phone's page reads it, with what a test cares about laid over the defaults.
 * @param over The fields that differ.
 */
const phoneRow = (over: Partial<PhoneRow>): PhoneRow => ({ id: "x", business: null, email: null, phone: null, website: null, stage: "new", kind: "lead", lead_group: null, call_only: false, place_id: null, draft_subject: null, draft_body: null, why: null, notes: null, do_not_contact: false, sent_at: null, created_at: "2026-12-12T13:00:00Z", ...over });

describe("outreach on the phone", () => {
  const now = new Date("2026-12-14T20:00:00Z");
  it("a Google Maps lead to call takes its name, number and rating from the listing read now", () => {
    const out = phoneOutreach(
      [phoneRow({ id: "a", place_id: "p1", lead_group: "none", call_only: true }), phoneRow({ id: "b", business: "Bison Haul", phone: "(408) 555-0100", call_only: true, why: "No way to ask for a quote" }), phoneRow({ id: "c", place_id: "p3", lead_group: "social", call_only: true, notes: "Called Dec 12, no answer." })],
      [
        { id: "p1", name: "Lopez Hauling", phone: "(408) 555-0134", rating: 4.9, reviews: 80 },
        { id: "p3", name: "Rivera Detail", phone: "(408) 555-0177", rating: 4.7, reviews: 300 },
      ],
      now,
    );
    // Not yet called come first, the better reviewed first. One already called goes last.
    expect(out.toCall.map((l) => [l.name, l.phone, l.why, l.called])).toEqual([
      ["Lopez Hauling", "(408) 555-0134", "No website", false],
      ["Bison Haul", "(408) 555-0100", "No way to ask for a quote", false],
      ["Rivera Detail", "(408) 555-0177", "A social page for a website", true],
    ]);
    expect(out.toCall[0].fromMaps).toBe(true);
    expect(out.toCall[1].fromMaps).toBe(false);
  });
  it("a listing that could not be read still shows as a lead, with no number", () => {
    const out = phoneOutreach([phoneRow({ place_id: "gone", lead_group: "none", call_only: true })], [], now);
    expect(out.toCall[0]).toMatchObject({ name: "A Google Maps listing", phone: null, rating: null });
  });
  it("drafts are oldest first with a held one marked, and only today's sends are listed", () => {
    const out = phoneOutreach(
      [
        phoneRow({ id: "d2", business: "Second", email: "b@b.com", stage: "drafted", draft_subject: "S2", draft_body: "Body", created_at: "2026-12-13T13:00:00Z", notes: "Held, not sent: no postal address." }),
        phoneRow({ id: "d1", business: "First", email: "a@a.com", stage: "drafted", draft_subject: "S1", draft_body: "Body", created_at: "2026-12-12T13:00:00Z" }),
        phoneRow({ id: "d0", business: "No address", stage: "drafted", draft_body: "Body" }),
        phoneRow({ id: "s1", business: "Today", email: "t@t.com", stage: "sent", sent_at: "2026-12-14T17:31:00Z" }),
        phoneRow({ id: "s0", business: "Friday", email: "f@f.com", stage: "sent", sent_at: "2026-12-11T17:31:00Z" }),
        phoneRow({ id: "n", business: "Asked out", email: "n@n.com", stage: "drafted", draft_body: "Body", do_not_contact: true }),
      ],
      [],
      now,
    );
    expect(out.drafts.map((d) => [d.name, d.held])).toEqual([["First", ""], ["Second", "no postal address"]]);
    expect(out.sent.map((s) => s.name)).toEqual(["Today"]);
  });
  it("the next send is the next weekday at 17:30 UTC", () => {
    expect(nextSend(new Date("2026-12-12T13:00:00Z")).toISOString()).toBe("2026-12-14T17:30:00.000Z");
    expect(nextSend(new Date("2026-12-14T17:30:00Z")).toISOString()).toBe("2026-12-15T17:30:00.000Z");
  });
  it("a stop by hand says who and on which day in California, and still reads without a name", () => {
    // 06:00 UTC on Tuesday is still Monday evening for Ali.
    expect(stoppedByHand(" Ali ", new Date("2026-12-15T06:00:00Z"))).toBe("Ali stopped it from the phone on Monday, Dec 14. Nothing goes out until sending is allowed again.");
    expect(stoppedByHand("", now)).toStartWith("A founder stopped it from the phone on Monday, Dec 14.");
  });
});
