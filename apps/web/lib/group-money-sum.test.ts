// T-317 (spec 9.7.1, 16 tests 27 to 31): the sum of the companies shown. Exact cents, the eight conditions in their order, exact reason texts. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exactText, toHomeFinance, type HomeFinanceView } from "./home-finance";
import { centsOf, formatCents, sumShown, type SumRow } from "./group-money-sum";

// The cards are the real ones, except in the one test that takes them away to prove a caveat is decided from the data.
const cards = vi.hoisted(() => ({ none: false }));
vi.mock("./home-finance", async (importActual) => {
  const actual = await importActual<typeof import("./home-finance")>();
  return { ...actual, financeCards: (...a: Parameters<typeof actual.financeCards>) => (cards.none ? [] : actual.financeCards(...a)) };
});
afterEach(() => {
  cards.none = false;
});

type Ok = Exclude<HomeFinanceView, { state: "no_access" }>;
type Over = { cash?: string | null; ar?: string | null; net?: string | null; asOf?: string | null; readAt?: string | null; lastReadAt?: string | null; pnlAsOf?: string | null; start?: string | null; end?: string | null; method?: string | null; shared?: boolean; cashUnmapped?: number; arUnmapped?: number; partial?: boolean; conn?: string | null };
type Full = Extract<Ok, { cash: unknown }>;
const T = "2026-11-12T15:00:00Z";
const NOW = new Date("2026-11-12T15:30:00Z");
const view = (o: Over = {}): Full => {
  const t = (k: "cash" | "ar" | "net", d: string): string | null => (k in o ? ((o as Record<string, string | null>)[k] ?? null) : d);
  const cash = t("cash", "100.00");
  const ar = t("ar", "20.00");
  const net = t("net", "30.00");
  return {
    state: "ok",
    asOf: o.asOf === undefined ? T : o.asOf,
    lastSyncAt: T,
    dataReadAt: o.readAt === undefined ? T : o.readAt,
    lastReadAt: o.lastReadAt === undefined ? T : o.lastReadAt,
    connectionStatus: o.conn === undefined ? "active" : o.conn,
    cash: { reason: null, total: cash === null ? null : 1, totalText: cash, asOf: null, accounts: o.shared ? [{ name: "Op", bookBalance: 1, shared: true }] : [], unmapped: o.cashUnmapped ?? 0, leftOut: 0, leftOutNames: [], unmappedNames: [] },
    ar: { reason: null, over30: ar === null ? null : 1, over30Text: ar, invoices: 1, unmapped: o.arUnmapped ?? 0 },
    pnl: { reason: null, income: 1, expenses: 1, net: net === null ? null : 1, netText: net, start: o.start === undefined ? "2026-11-01" : o.start, end: o.end === undefined ? "2026-11-12" : o.end, method: o.method === undefined ? "accrual" : o.method, partial: o.partial ?? false, asOf: o.pnlAsOf ?? null },
  };
};
const row = (laneId: string, laneName: string, f: Ok = view()): SumRow => ({ laneId, laneName, finance: f });
const A = (f?: Ok) => row("AA", "Alpha Co", f);
const B = (f?: Ok) => row("BB", "Beta Co", f);
const shownCols = (rows: SumRow[]) => {
  const s = sumShown(rows, NOW);
  return [s.cash, s.ar30, s.pnl].map((c) => ("notShown" in c ? c.notShown : c.value));
};

describe("exact text and cents", () => {
  it("0.10 + 0.20 is $0.30; 9999999999999.99 + 0.01 is exact; negatives", () => {
    expect(shownCols([A(view({ cash: "0.10" })), B(view({ cash: "0.20" }))])[0]).toBe("$0.30");
    expect(shownCols([A(view({ cash: "9999999999999.99" })), B(view({ cash: "0.01" }))])[0]).toBe("$10,000,000,000,000.00");
    expect(shownCols([A(view({ cash: "-30.5" })), B(view({ cash: "10.5" }))])[0]).toBe("-$20.00");
    expect(shownCols([A(view({ cash: "-0.05" })), B(view({ cash: "0.05" }))])[0]).toBe("$0.00");
    expect(shownCols([A(view({ cash: "5" })), B(view({ cash: "-0.07" }))])[0]).toBe("$4.93");
  });
  it("a number and a string input give the same text; a value outside the exact range is null", () => {
    expect(exactText(1234.5)).toBe("1234.5");
    expect(exactText("1234.50")).toBe("1234.50");
    expect(centsOf(exactText(1234.5))).toBe(centsOf(exactText("1234.50")));
    expect(exactText(-20)).toBe("-20");
    for (const v of [12345678901234.5, 1e21, 0.001, 1e-7, Number.NaN, Infinity, "12345678901234567.00", "1.234", "1e3", " 1", "", null, undefined, {}]) expect(exactText(v), String(v)).toBeNull();
    expect(exactText("1234567890123456.78")).toBe("1234567890123456.78");
    expect(exactText(9999999999999.99)).toBe("9999999999999.99");
  });
  it("toHomeFinance keeps the text next to the number for a JSON number and for a JSON string, and null when it cannot be exact", () => {
    const v = toHomeFinance([{ state: "ok", cash_total: 1000.1, ar_over_30: "20.00", pnl_net: 1e21, pnl_income: 1, pnl_expenses: 1 }]);
    if (v.state !== "ok") throw new Error("state");
    expect([v.cash.totalText, v.ar.over30Text, v.pnl.netText]).toEqual(["1000.1", "20.00", null]);
    expect([v.cash.total, v.ar.over30]).toEqual([1000.1, 20]);
  });
  it("formatCents groups thousands and pads cents", () => {
    expect(formatCents(BigInt(123456))).toBe("$1,234.56");
    expect(formatCents(BigInt(-2000))).toBe("-$20.00");
    expect(formatCents(BigInt(5))).toBe("$0.05");
    expect(formatCents(BigInt(-5))).toBe("-$0.05");
  });
  // An oracle that shares nothing with the code under test: schoolbook addition and subtraction on digit strings and a comma loop. No BigInt, no centsOf, no formatCents.
  const cents = (t: string) => {
    const [w = "0", f = ""] = t.replace("-", "").split(".");
    return { neg: t.startsWith("-"), digits: `${w}${f.padEnd(2, "0")}`.replace(/^0+(?=\d)/, "") };
  };
  const digit = (s: string, i: number) => (i >= 0 ? s.charCodeAt(i) - 48 : 0);
  const bigger = (a: string, b: string) => (a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0);
  const addDigits = (a: string, b: string) => {
    let out = "";
    let carry = 0;
    for (let i = a.length - 1, j = b.length - 1; i >= 0 || j >= 0 || carry > 0; i--, j--) {
      const d = digit(a, i) + digit(b, j) + carry;
      out = `${d % 10}${out}`;
      carry = d >= 10 ? 1 : 0;
    }
    return out === "" ? "0" : out;
  };
  const subDigits = (a: string, b: string) => {
    let out = "";
    let borrow = 0;
    for (let i = a.length - 1, j = b.length - 1; i >= 0; i--, j--) {
      let d = digit(a, i) - borrow - digit(b, j);
      borrow = d < 0 ? 1 : 0;
      if (d < 0) d += 10;
      out = `${d}${out}`;
    }
    return out.replace(/^0+(?=\d)/, "");
  };
  const oracle = (x: string, y: string) => {
    const a = cents(x);
    const b = cents(y);
    const order = bigger(a.digits, b.digits);
    const mag = a.neg === b.neg ? addDigits(a.digits, b.digits) : order === 0 ? "0" : order > 0 ? subDigits(a.digits, b.digits) : subDigits(b.digits, a.digits);
    const neg = mag !== "0" && (a.neg === b.neg ? a.neg : order > 0 ? a.neg : b.neg);
    const padded = mag.padStart(3, "0");
    const whole = padded.slice(0, -2);
    let grouped = "";
    for (let i = 0; i < whole.length; i++) grouped += `${i > 0 && (whole.length - i) % 3 === 0 ? "," : ""}${whole.charAt(i)}`;
    return `${neg ? "-" : ""}$${grouped}.${padded.slice(-2)}`;
  };
  it("the oracle itself, on sums worked by hand", () => {
    expect(oracle("0.10", "0.20")).toBe("$0.30");
    expect(oracle("9999999999999.99", "0.01")).toBe("$10,000,000,000,000.00");
    expect(oracle("-20", "0")).toBe("-$20.00");
    expect(oracle("1000", "-0.01")).toBe("$999.99");
    expect(oracle("-1234567.8", "0.3")).toBe("-$1,234,567.50");
    expect(oracle("-0", "0")).toBe("$0.00");
  });
  it("texts with one decimal or none (a JSON number drops trailing zeros) and sums that cross zero, worked by hand", () => {
    const sum = (x: string, y: string) => shownCols([A(view({ cash: x })), B(view({ cash: y }))])[0];
    expect(sum("0.1", "0.2")).toBe("$0.30");
    expect(sum("5", "-0.5")).toBe("$4.50");
    expect(sum("-0.5", "0.1")).toBe("-$0.40");
    expect(sum("1234.5", "0.05")).toBe("$1,234.55");
    expect(sum("999999.99", "0.01")).toBe("$1,000,000.00");
    expect(sum("-1000000", "0.01")).toBe("-$999,999.99");
  });
  it("property: for random pairs of texts with 0, 1 or 2 decimals the shown sum equals the sum worked on the digits (an oracle that shares no code with the sum)", () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const text = () => {
      const digits = Math.floor(rnd() * 13) + 1;
      let whole = "";
      for (let i = 0; i < digits; i++) whole += String(Math.floor(rnd() * 10));
      whole = whole.replace(/^0+(?=\d)/, "");
      const kind = rnd();
      const dec = kind < 0.34 ? "" : kind < 0.67 ? `.${String(Math.floor(rnd() * 10))}` : `.${String(Math.floor(rnd() * 100)).padStart(2, "0")}`;
      return `${rnd() < 0.4 ? "-" : ""}${whole}${dec}`;
    };
    for (let i = 0; i < 400; i++) {
      const x = text();
      const y = text();
      expect(shownCols([A(view({ cash: x })), B(view({ cash: y }))])[0], `${x} + ${y}`).toBe(oracle(x, y));
    }
  });
});

describe("the sum row's values", () => {
  it("adds each column, as-of is the earliest summed time, P&L carries the month, nothing else shown", () => {
    const s = sumShown([A(view({ cash: "100.00", readAt: "2026-11-12T16:00:00Z" })), B(view({ cash: "50.25", readAt: "2026-11-12T14:00:00Z" }))], NOW);
    expect(s.cash).toMatchObject({ value: "$150.25", asOf: "2026-11-12T14:00:00Z" });
    expect(s.cash).toHaveProperty("asOfLine", expect.stringMatching(/^As of Nov 12, 9:00 AM ET$/));
    expect(s.ar30).toMatchObject({ value: "$40.00" });
    expect(s.pnl).toMatchObject({ value: "$60.00", qualifier: "Net, November 2026" });
  });
});

describe("the conditions, their exact texts, and their order", () => {
  const cash = (rows: SumRow[]) => shownCols(rows)[0];
  it("1: a figure is missing (state not ok, a reason, a null value, no exact text)", () => {
    expect(cash([A(), B({ state: "not_connected" } as unknown as Ok)])).toBe("Sum not shown: no figure for Beta Co");
    expect(cash([A({ state: "unavailable" } as unknown as Ok), B({ state: "no_data" } as unknown as Ok)])).toBe("Sum not shown: no figure for Alpha Co and Beta Co");
    const reason = view();
    reason.cash.reason = "no_own_bank_accounts";
    expect(shownCols([A(reason), B()])).toEqual(["Sum not shown: no figure for Alpha Co", "$40.00", "$60.00"]); // each column on its own
    expect(cash([A(view({ cash: null })), B()])).toBe("Sum not shown: no figure for Alpha Co");
    const inexact = view();
    inexact.cash.total = 12345678901234.5;
    inexact.cash.totalText = null;
    expect(cash([A(inexact), B()])).toBe("Sum not shown: cannot be added exactly");
    const noText = view();
    noText.pnl.income = null;
    expect(shownCols([A(noText), B()])[2]).toBe("Sum not shown: no figure for Alpha Co");
  });
  it("2 (T-332): no read time refuses the cash and AR sums, with no fallback; the P&L keeps the report's own time", () => {
    expect(shownCols([A(view({ readAt: null })), B()])).toEqual(["Sum not shown: no as-of time for Alpha Co", "Sum not shown: no as-of time for Alpha Co", "$60.00"]);
    // A processing time, a cash time or a sync time never stands in for the read time (fail closed).
    expect(cash([A({ ...view({ readAt: null, asOf: T }), lastSyncAt: T, cash: { ...view().cash, asOf: T } }), B()])).toBe("Sum not shown: no as-of time for Alpha Co");
    expect(cash([A(view({ readAt: null })), B(view({ readAt: null }))])).toBe("Sum not shown: no as-of time for Alpha Co and Beta Co");
    // The processing time is not needed when the read time is there.
    expect(cash([A(view({ asOf: null })), B()])).toBe("$200.00");
    expect(shownCols([A(view({ asOf: null, pnlAsOf: null })), B()])[2]).toBe("Sum not shown: no as-of time for Alpha Co");
  });
  it("2: an as-of text that is not a time counts as no as-of time (nothing throws)", () => {
    expect(shownCols([A(view({ readAt: "not a time" })), B()])).toEqual(["Sum not shown: no as-of time for Alpha Co", "Sum not shown: no as-of time for Alpha Co", "$60.00"]);
    expect(cash([A(view({ readAt: "2026-13-45T99:00:00Z" })), B()])).toBe("Sum not shown: no as-of time for Alpha Co");
  });
  it("3: the day is the New York day at midnight and across both clock changes", () => {
    const same = (x: string, y: string) => cash([A(view({ readAt: x, lastReadAt: x })), B(view({ readAt: y, lastReadAt: y }))]);
    const apart = "Sum not shown: the figures are not from the same day";
    expect(same("2026-11-12T04:59:59Z", "2026-11-12T05:00:00Z")).toBe(apart); // 11:59:59 PM and midnight Eastern standard time
    expect(same("2026-11-12T05:00:00Z", "2026-11-13T04:59:59Z")).toBe("$200.00"); // midnight and 11:59:59 PM of the same day
    expect(same("2026-11-01T03:59:59Z", "2026-11-01T04:00:00Z")).toBe(apart); // the night the clocks go back: midnight is still daylight time
    expect(same("2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z")).toBe("$200.00"); // 1:30 AM twice, one day
    expect(same("2026-11-01T04:00:00Z", "2026-11-02T04:59:59Z")).toBe("$200.00"); // that day is 25 hours long
    expect(same("2026-03-08T04:59:59Z", "2026-03-08T05:00:00Z")).toBe(apart); // the night the clocks go forward
    expect(same("2026-03-08T05:00:00Z", "2026-03-09T03:59:59Z")).toBe("$200.00"); // that day is 23 hours long
  });
  it("3: the as-of times are on different New York calendar days (test 29)", () => {
    expect(cash([A(view({ readAt: "2026-11-12T20:00:00Z" })), B(view({ readAt: "2026-11-13T20:00:00Z" }))])).toBe("Sum not shown: the figures are not from the same day");
    expect(cash([A(view({ readAt: "2026-11-12T20:00:00Z" })), B(view({ readAt: "2026-11-13T03:00:00Z" }))])).toBe("$200.00"); // 10 PM ET the same day
  });
  it("4: the P&L months differ (P&L column only)", () => {
    const r = shownCols([A(), B(view({ start: "2026-10-01", end: "2026-10-31" }))]);
    expect(r).toEqual(["$200.00", "$40.00", "Sum not shown: the months differ"]);
    expect(shownCols([A(), B(view({ end: "2026-11-11" }))])[2]).toBe("Sum not shown: the months differ");
  });
  it("5: the accounting method differs or is unknown", () => {
    expect(shownCols([A(), B(view({ method: "cash" }))])[2]).toBe("Sum not shown: the accounting methods differ");
    expect(shownCols([A(), B(view({ method: null }))])[2]).toBe("Sum not shown: accounting method unknown for Beta Co");
  });
  it("6: a shared bank account (cash only)", () => {
    expect(shownCols([A(view({ shared: true })), B()])).toEqual(["Sum not shown: a bank account is shared between companies", "$40.00", "$60.00"]);
  });
  it("7: a caveat on the figure, as the card says it (test 28)", () => {
    expect(shownCols([A(view({ cashUnmapped: 2 })), B()])).toEqual(["Sum not shown: Alpha Co excludes 2 unmapped accounts", "$40.00", "$60.00"]);
    expect(shownCols([A(), B(view({ arUnmapped: 1, partial: true }))])).toEqual(["$200.00", "Sum not shown: Beta Co excludes 1 invoice with no company", "Sum not shown: Beta Co's payroll accounts are not included"]);
    expect(cash([A(view({ cashUnmapped: 1 })), B(view({ cashUnmapped: 3 }))])).toBe("Sum not shown: Alpha Co excludes 1 unmapped account and Beta Co excludes 3 unmapped accounts");
  });
  it("T-335: the payroll reason reads grammatically for one and for two companies", () => {
    expect(shownCols([A(view({ partial: true })), B()])[2]).toBe("Sum not shown: Alpha Co's payroll accounts are not included");
    expect(shownCols([A(view({ partial: true })), B(view({ partial: true }))])[2]).toBe("Sum not shown: Alpha Co's and Beta Co's payroll accounts are not included");
  });
  it("7: whether a caveat applies is read from the data: with no card line to quote, the sum is still withheld", () => {
    cards.none = true;
    expect(cash([A(view({ cashUnmapped: 2 })), B()])).toBe("Sum not shown: Alpha Co has a caveat on this figure");
    expect(shownCols([A(view({ arUnmapped: 1 })), B()])[1]).toBe("Sum not shown: Alpha Co has a caveat on this figure");
    // The P&L caveat has one fixed meaning (payroll rows removed), so its reason does not quote the card either.
    expect(shownCols([A(), B(view({ partial: true }))])[2]).toBe("Sum not shown: Beta Co's payroll accounts are not included");
    expect(cash([A(), B()])).toBe("$200.00");
  });
  it("8: the connection needs attention", () => {
    expect(cash([A(view({ conn: "reconnect_required" })), B()])).toBe("Sum not shown: Alpha Co's QuickBooks figures may be out of date");
    expect(cash([A(), B(view({ conn: "degraded" }))])).toBe("Sum not shown: Beta Co's QuickBooks figures may be out of date");
    expect(cash([A(view({ conn: "degraded" })), B(view({ conn: "reconnect_required" }))])).toBe("Sum not shown: Alpha Co's and Beta Co's QuickBooks figures may be out of date");
  });
  it("9 (T-330, T-332): a company whose figures are behind QuickBooks refuses the cash and AR sums; the P&L sum is not affected", () => {
    // Read 7 hours after the data the figures describe (more than the 6-hour rule); the as-of day is the same.
    const behind = (o: Over = {}): Full => view({ readAt: "2026-11-12T15:00:00Z", lastReadAt: "2026-11-12T22:00:00Z", ...o });
    expect(shownCols([A(behind()), B()])).toEqual(["Sum not shown: Alpha Co's figures are behind QuickBooks", "Sum not shown: Alpha Co's figures are behind QuickBooks", "$60.00"]);
    expect(shownCols([A(behind()), B(behind())])[0]).toBe("Sum not shown: Alpha Co's and Beta Co's figures are behind QuickBooks");
    expect(shownCols([A(), B(behind())])[1]).toBe("Sum not shown: Beta Co's figures are behind QuickBooks");
    // Exactly 6 hours is not behind (the same boundary as the flag).
    expect(cash([A(view({ lastReadAt: "2026-11-12T21:00:00Z" })), B()])).toBe("$200.00");
    // After the connection reason (8), before the sum: a degraded connection is told first.
    expect(cash([A({ ...behind(), connectionStatus: "degraded" }), B()])).toBe("Sum not shown: Alpha Co's QuickBooks figures may be out of date");
  });
  it("9 (T-332): a webhook run moves last_sync_at only: a later sync time with the same last read is NOT behind (the sum is shown)", () => {
    const webhook: Full = { ...view(), lastSyncAt: "2026-11-12T22:00:00Z" };
    expect(shownCols([A(webhook), B()])).toEqual(["$200.00", "$40.00", "$60.00"]);
  });
  it("9 (T-332): with the read time but no last read time, today's rule (last sync against the processing time) decides", () => {
    const old: Full = { ...view({ lastReadAt: null }), lastSyncAt: "2026-11-12T22:00:00Z" };
    expect(shownCols([A(old), B()])).toEqual(["Sum not shown: Alpha Co's figures are behind QuickBooks", "Sum not shown: Alpha Co's figures are behind QuickBooks", "$60.00"]);
    expect(shownCols([A({ ...old, lastSyncAt: "2026-11-12T21:00:00Z" }), B()])[0]).toBe("$200.00");
  });
  it("order: 1 before 2 before 3 before 4 before 5 before 6 before 7 before 8", () => {
    const base: Over = { conn: "degraded", cashUnmapped: 1, shared: true, method: "cash", start: "2026-10-01", readAt: "2026-11-14T15:00:00Z" };
    const run = (o: Over, third: Ok | null = null) => shownCols([A(third ?? view({ ...base, ...o })), B(view({ pnlAsOf: "2026-11-13T15:00:00Z" }))]);
    // 8 only -> 7 -> 6 -> 3 -> 2 -> 1, peeling the higher-priority condition on at a time
    expect(run({})[0]).toBe("Sum not shown: the figures are not from the same day"); // 3 beats 6, 7, 8
    expect(run({ readAt: T })[0]).toBe("Sum not shown: a bank account is shared between companies"); // 6 beats 7, 8 (same day now)
    expect(run({ readAt: T, shared: false })[0]).toBe("Sum not shown: Alpha Co excludes 1 unmapped account");
    expect(run({ readAt: T, shared: false, cashUnmapped: 0 })[0]).toBe("Sum not shown: Alpha Co's QuickBooks figures may be out of date");
    // P&L: months (4) before methods (5) before caveat (7)
    const p = (o: Over) => shownCols([A(view({ ...o })), B()])[2];
    expect(p({ start: "2026-10-01", method: "cash", partial: true })).toBe("Sum not shown: the months differ");
    expect(p({ method: "cash", partial: true, conn: "degraded" })).toBe("Sum not shown: the accounting methods differ");
    expect(p({ partial: true, conn: "degraded" })).toBe("Sum not shown: Alpha Co's payroll accounts are not included");
    // 2 before 3, 1 before 2
    expect(shownCols([A(view({ readAt: null })), B(view({ readAt: "2026-11-20T15:00:00Z" }))])[1]).toBe("Sum not shown: no as-of time for Alpha Co");
    expect(shownCols([A(view({ readAt: null, ar: null })), B()])[1]).toBe("Sum not shown: no figure for Alpha Co");
    expect(shownCols([A({ state: "no_data", asOf: null } as unknown as Ok), B()])[0]).toBe("Sum not shown: no figure for Alpha Co");
  });
});

describe("source", () => {
  it("group-money-sum.ts has no Number(, parseFloat, parseInt, Math. or unary plus on figure text, no I/O, no clock, no log", () => {
    const src = readFileSync(resolve(__dirname, "group-money-sum.ts"), "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const bad of [/\bNumber\s*\(/, /\bparseFloat\b/, /\bparseInt\b/, /\bMath\s*\./, /(?:^|[=(,:?&|]\s*)\+\s*[A-Za-z_(]/m, /\bDate\.now\b/, /\bnew Date\(\s*\)/, /\bconsole\b/, /\bfetch\b/, /\.rpc\b/]) expect(src, String(bad)).not.toMatch(bad);
  });
});
