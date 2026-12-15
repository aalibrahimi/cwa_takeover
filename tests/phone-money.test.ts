/**
 * phone-money.test.ts. What the phone's Dashboard and Money page say is owed and what came in this month.
 *
 *   bun test
 *
 * Pure rules only, no database. What is checked: a test invoice with no client is never owed, the oldest
 * unpaid invoice leads, an invoice belongs to the month it was paid in, and the sentences read right for
 * none, one and many.
 */
import { describe, expect, test } from "bun:test";
import type { Invoice } from "../src/app/app/data";
import { cameIn, cameInLine, owedLine, paidAt, payerOf, totalOf, unpaidInvoices } from "../src/app/app/moneyRules";

/**
 * An invoice with what a test cares about laid over the defaults.
 * @param over The fields that differ.
 */
const inv = (over: Partial<Invoice>): Invoice => ({ invoice_id: 1, invoice_title: null, client_name: "Northwind", status: "pending", subtotal: 100, outcome: 100, creation_date: new Date(2026, 11, 2, 9).getTime(), client_account_id: "c1", reminder_count: 0, paid_at: null, ...over });
const now = new Date(2026, 11, 14, 20);

describe("what is owed on the phone", () => {
  test("only an unpaid invoice raised to a client is owed, the oldest first", () => {
    const list = [inv({ invoice_id: 15, outcome: 4715.2 }), inv({ invoice_id: 2, outcome: 3200.89, client_account_id: null, creation_date: 1762432344933 }), inv({ invoice_id: 14, status: "paid", paid_at: "2026-11-29T06:32:56+00:00" }), inv({ invoice_id: 16, outcome: 50, creation_date: String(new Date(2026, 10, 20).getTime()) })];
    const unpaid = unpaidInvoices(list);
    expect(unpaid.map((i) => i.invoice_id)).toEqual([16, 15]);
    expect(totalOf(unpaid)).toBeCloseTo(4765.2);
  });
  test("an old invoice with no total uses its subtotal", () => {
    expect(totalOf([inv({ outcome: null, subtotal: 60 })])).toBe(60);
  });
  test("the sentence names the oldest and how long ago it went", () => {
    expect(owedLine([], [], now)).toBe("Every invoice is paid.");
    expect(owedLine([inv({})], [], now)).toBe("1 invoice, sent to Northwind 12 days ago.");
    expect(owedLine([inv({ creation_date: new Date(2026, 11, 14, 8).getTime() })], [], now)).toBe("1 invoice, sent to Northwind today.");
    expect(owedLine([inv({ creation_date: new Date(2026, 11, 13, 8).getTime() })], [], now)).toBe("1 invoice, sent to Northwind yesterday.");
    expect(owedLine([inv({ client_name: null }), inv({ invoice_id: 2 })], [], now)).toBe("2 invoices. The oldest went to a client 12 days ago.");
    expect(owedLine([inv({ creation_date: "not a date" })], [], now)).toBe("1 invoice, to Northwind.");
  });
  test("an invoice tied to a client is named by the client, not by the contact written on it", () => {
    const clients = [{ id: "c1", name: "Revora" }];
    expect(payerOf(inv({ client_name: "Ibrahim" }), clients)).toBe("Revora");
    expect(payerOf(inv({ client_name: "Ibrahim", client_account_id: "gone" }), clients)).toBe("Ibrahim");
    expect(payerOf(inv({ client_name: null, client_account_id: null }), clients)).toBe("a client");
    expect(owedLine([inv({ client_name: "Ibrahim" })], clients, now)).toBe("1 invoice, sent to Revora 12 days ago.");
  });
});

describe("what came in this month on the phone", () => {
  const list = [
    inv({ invoice_id: 12, status: "paid", outcome: 850, paid_at: new Date(2026, 10, 27, 7).toISOString() }),
    inv({ invoice_id: 13, status: "paid", outcome: 425, paid_at: new Date(2026, 10, 28, 3).toISOString() }),
    inv({ invoice_id: 20, status: "paid", outcome: 300, creation_date: new Date(2026, 10, 25).getTime(), paid_at: new Date(2026, 11, 3, 10).toISOString() }),
    inv({ invoice_id: 21, status: "paid", outcome: 200, paid_at: new Date(2026, 11, 9, 10).toISOString() }),
    inv({ invoice_id: 9, status: "paid", outcome: 75, paid_at: null }),
    inv({ invoice_id: 15, outcome: 4715.2 }),
  ];
  test("an invoice counts in the month it was paid, the latest first", () => {
    const c = cameIn(list, now);
    expect(c.rows.map((i) => i.invoice_id)).toEqual([21, 20]);
    expect(c.total).toBe(500);
    expect(c.lastRows.map((i) => i.invoice_id)).toEqual([13, 12]);
    expect(c.lastTotal).toBe(1275);
    expect([c.monthName, c.lastName]).toEqual(["December", "November"]);
  });
  test("a paid invoice with no date is in the all-time sum and in no month", () => {
    const c = cameIn(list, now);
    expect(c.allCount).toBe(5);
    expect(c.allTotal).toBe(1850);
    expect(paidAt(list[4])).toBeNull();
  });
  test("an unpaid invoice never has a paid date, whatever the row carries", () => {
    expect(paidAt(inv({ paid_at: "2026-12-01T00:00:00Z" }))).toBeNull();
  });
  test("January looks back to December of the year before", () => {
    const c = cameIn([inv({ status: "paid", outcome: 90, paid_at: new Date(2026, 11, 30, 12).toISOString() })], new Date(2027, 0, 2, 12));
    expect(c.rows).toHaveLength(0);
    expect([c.lastName, c.lastTotal]).toEqual(["December", 90]);
  });
  test("the sentence says the month and sets last month beside it", () => {
    expect(cameInLine(cameIn(list, now))).toBe("From 2 invoices paid in December. November brought $1,275 from 2 invoices.");
    expect(cameInLine(cameIn(list.slice(0, 2), now))).toBe("No invoice has been paid in December yet. November brought $1,275 from 2 invoices.");
    expect(cameInLine(cameIn([list[3]], now))).toBe("From 1 invoice paid in December.");
    expect(cameInLine(cameIn([], now))).toBe("No invoice has been paid in December yet.");
  });
});
