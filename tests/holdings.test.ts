import { describe, expect, test } from "bun:test";
import { mergeLots, withPrices, type Quote } from "../src/lib/widgets/holdings";

describe("mergeLots", () => {
  test("two lots of one stock become one holding at the average price paid", () => {
    expect(mergeLots([{ symbol: "MSFT", qty: 10, entry_price: 400 }, { symbol: "MSFT", qty: 30, entry_price: 440 }, { symbol: "SPY", qty: 2, entry_price: 700 }])).toEqual([{ symbol: "MSFT", shares: 40, entry: 430 }, { symbol: "SPY", shares: 2, entry: 700 }]);
  });
  test("a lot with no shares is left out", () => {
    expect(mergeLots([{ symbol: "X", qty: 0, entry_price: 5 }])).toEqual([]);
  });
});

describe("withPrices", () => {
  const q = (closes: number[], price: number): Quote => ({ price, days: closes.map((close, i) => ({ day: `12-0${i + 1}`, close })) });
  test("worth, gain, the day's move and the order", () => {
    const out = withPrices([{ symbol: "A", shares: 10, entry: 100 }, { symbol: "B", shares: 1, entry: 50 }], new Map([["A", q([100, 110], 110)], ["B", q([60, 40], 40)]]));
    expect(out.holdings.map((h) => h.symbol)).toEqual(["A", "B"]);
    expect(out.value).toBe(1140);
    expect(out.gain).toBe(90);
    expect(out.holdings[0].dayPct).toBe(10);
    expect(out.holdings[1].gainPct).toBe(-20);
    expect(out.line).toEqual([{ label: "12-01", value: 1060 }, { label: "12-02", value: 1140 }]);
  });
  test("a stock with no price counts at what was paid and is left out of the gain and the line", () => {
    const out = withPrices([{ symbol: "A", shares: 10, entry: 100 }, { symbol: "B", shares: 1, entry: 50 }], new Map<string, Quote | null>([["A", q([100, 110], 110)], ["B", null]]));
    expect(out.value).toBe(1150);
    expect(out.gain).toBe(100);
    expect(out.unpriced).toBe(1);
    expect(out.holdings[1].price).toBeNull();
    expect(out.line).toEqual([{ label: "12-01", value: 1000 }, { label: "12-02", value: 1100 }]);
  });
  test("no prices at all: no gain, no line", () => {
    const out = withPrices([{ symbol: "A", shares: 2, entry: 10 }], new Map());
    expect(out.gain).toBeNull();
    expect(out.line).toEqual([]);
    expect(out.value).toBe(20);
  });
});
