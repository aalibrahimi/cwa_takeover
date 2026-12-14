import { describe, expect, test } from "bun:test";
import { amountPaid, billingSender, cardLast4, dollars, newExpenses, readReceipt, readSince, type KnownExpense, type ReceiptMail } from "../src/lib/receipts";

// The wording below is how each service really writes its receipt, shortened.
const VERCEL = "Vercel Inc. Receipt from Vercel Inc. $20.00 Paid on December 10, 2026 Receipt #0000-0000 Dec 7, 2026 to Jan 6, 2027 Pro Qty 1 $20.00 Total $20.00 Amount paid $20.00 Download receipt";
const SUPABASE = "Your invoice has been paid. $53.71 has been charged to your payment method. Invoice No. X-00025 $53.71 Paid";
const ELEVEN = "Receipt from Eleven Labs Inc. $22.00 Paid on November 25, 2026 Nov 25 to Dec 25, 2026 Creator (per subscription) Qty 1 $22.00 Total $22.00 Amount paid $22.00";
const PLAID = "Payment Received Thank you. Invoice: Invoice #S-1 Payment: 1 Date: 11/10/2026 Amount Paid: $1.65 This email confirms";
const HOSTINGER = "Payment received codewithali.com is renewed Your order summary codewithali.com .COM Domain (1 year) 19.99 USD ICANN fee (1 year) 0.20 USD Total paid 20.19 USD";

const mail = (over: Partial<ReceiptMail>): ReceiptMail => ({ id: "m1", sender: "invoice+statements@vercel.com", subject: "Your receipt from Vercel Inc. #1", body: VERCEL, date: "2027-01-11T03:23:26Z", ...over });
const held = (over: Partial<KnownExpense>): KnownExpense => ({ vendor: "Vercel", amount_cents: 2000, paid_on: "2026-12-11", mail_id: "old1", ...over });

describe("reading a receipt", () => {
  test("only the listed senders are read, and a Stripe receipt only when it names a listed service", () => {
    expect(billingSender("invoice+statements@vercel.com", "Your receipt from Vercel Inc.")?.vendor).toBe("Vercel");
    expect(billingSender("invoice+statements+acct_1@stripe.com", "Your receipt from Eleven Labs Inc. #2")?.vendor).toBe("ElevenLabs");
    expect(billingSender("invoice+statements+acct_9@stripe.com", "Your receipt from Some Shop")).toBeNull();
    expect(billingSender("no_reply@email.apple.com", "Your receipt from Apple.")).toBeNull();
  });
  test("each service's own wording gives its amount", () => {
    expect([VERCEL, SUPABASE, ELEVEN, PLAID, HOSTINGER].map(amountPaid)).toEqual([2000, 5371, 2200, 165, 2019]);
    expect(amountPaid("Thank you for being a customer.")).toBeNull();
  });
  test("the card is read by its last four only, and only from the wording a receipt uses for a card", () => {
    // The digits here are made up.
    expect(cardLast4("Receipt from Vercel Inc. $20.00 Paid on December 10, 2026 with - 4242 Receipt #0000-0000")).toBe("4242");
    expect(cardLast4("Payment method: Visa - 4242")).toBe("4242");
    expect(cardLast4("charged to your card ending in 1881.")).toBe("1881");
    expect(cardLast4(VERCEL)).toBeNull();
    expect(cardLast4(HOSTINGER)).toBeNull();
    expect(cardLast4("Paid on December 10, 2026 with - 4242424242424242")).toBeNull();
    expect(readReceipt(mail({ body: VERCEL.replace("Paid on December 10, 2026", "Paid on December 10, 2026 with - 4242") }))?.cardLast4).toBe("4242");
  });
  test("a receipt becomes one payment, dated the day it arrived", () => {
    expect(readReceipt(mail({}))).toEqual({ mailId: "m1", vendor: "Vercel", amountCents: 2000, paidOn: "2027-01-11", cadence: "monthly", what: "Pro", cardLast4: null });
    expect(readReceipt(mail({ sender: "Team <team@info.hostinger.com>", subject: "Your renewal is confirmed", body: HOSTINGER }))?.what).toBe("codewithali.com");
  });
});

describe("how far back to look", () => {
  const now = new Date("2027-01-12T14:00:00Z");
  test("a week before the newest receipt held", () => {
    expect(readSince([held({ paid_on: "2026-12-07" }), held({})], now)).toBe("2026-12-04T00:00:00.000Z");
  });
  test("a row typed in by hand does not move the date", () => {
    expect(readSince([held({}), held({ paid_on: "2027-01-10", mail_id: null })], now)).toBe("2026-12-04T00:00:00.000Z");
  });
  test("a hundred days when nothing is held", () => {
    expect(readSince([], now)).toBe("2026-10-04T14:00:00.000Z");
  });
});

describe("which receipts are new", () => {
  test("a receipt not held is added", () => {
    const out = newExpenses([mail({})], [held({})]);
    expect(out.add.map((e) => `${e.vendor} ${e.paidOn}`)).toEqual(["Vercel 2027-01-11"]);
    expect(out.unread).toEqual([]);
  });
  test("one held by its email ID is left alone, whatever it says now", () => {
    expect(newExpenses([mail({ id: "old1" })], [held({})]).add).toEqual([]);
  });
  test("the same service and amount within a day is the same payment under another ID", () => {
    expect(newExpenses([mail({ id: "other", date: "2026-12-10T23:50:00Z" })], [held({})]).add).toEqual([]);
    expect(newExpenses([mail({ id: "other", date: "2026-12-12T00:10:00Z" })], [held({ mail_id: null })]).add).toEqual([]);
  });
  test("the same amount a month later is a new payment", () => {
    expect(newExpenses([mail({ id: "jan" })], [held({})]).add.length).toBe(1);
  });
  test("the same email twice in one answer is stored once", () => {
    expect(newExpenses([mail({}), mail({})], []).add.length).toBe(1);
    expect(newExpenses([mail({ id: "a" }), mail({ id: "b", date: "2027-01-11T09:00:00Z" })], []).add.length).toBe(1);
  });
  test("mail from nobody on the list is dropped, even if the route returned it", () => {
    const out = newExpenses([mail({ id: "x", sender: "no_reply@email.apple.com", subject: "Your receipt from Apple.", body: "Total $9.99" })], []);
    expect(out).toEqual({ add: [], unread: [] });
  });
  test("a listed sender's email with no amount is counted, never guessed", () => {
    const out = newExpenses([mail({ id: "n", subject: "Your Supabase invoice is ready", sender: "invoice+statements@supabase.com", body: "See the attached PDF." })], []);
    expect(out.add).toEqual([]);
    expect(out.unread).toEqual(["Your Supabase invoice is ready"]);
  });
  test("new payments come oldest first", () => {
    const out = newExpenses([mail({ id: "b", date: "2027-01-11T00:00:00Z" }), mail({ id: "a", sender: "invoice+statements@supabase.com", subject: "Receipt", body: SUPABASE, date: "2027-01-07T00:00:00Z" })], []);
    expect(out.add.map((e) => e.vendor)).toEqual(["Supabase", "Vercel"]);
  });
});

test("cents read as dollars", () => {
  expect(dollars(2000)).toBe("$20.00");
  expect(dollars(120450)).toBe("$1,204.50");
});
