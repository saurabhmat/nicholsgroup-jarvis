// T-317 (spec 9.7.1, 16 tests 27 to 31): the sum of the companies shown. Exact cents, the eight conditions in their order, exact reason texts. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { exactText, toHomeFinance, type HomeFinanceView } from "./home-finance";
import { centsOf, formatCents, sumShown, type SumRow } from "./group-money-sum";

type Ok = Exclude<HomeFinanceView, { state: "no_access" }>;
type Over = { cash?: string | null; ar?: string | null; net?: string | null; asOf?: string | null; cashAsOf?: string | null; pnlAsOf?: string | null; start?: string | null; end?: string | null; method?: string | null; shared?: boolean; cashUnmapped?: number; arUnmapped?: number; partial?: boolean; conn?: string | null };
type Full = Extract<Ok, { cash: unknown }>;
const T = "2026-11-12T15:00:00Z";
const view = (o: Over = {}): Full => {
  const t = (k: "cash" | "ar" | "net", d: string): string | null => (k in o ? ((o as Record<string, string | null>)[k] ?? null) : d);
  const cash = t("cash", "100.00");
  const ar = t("ar", "20.00");
  const net = t("net", "30.00");
  return {
    state: "ok",
    asOf: o.asOf === undefined ? T : o.asOf,
    lastSyncAt: T,
    connectionStatus: o.conn === undefined ? "active" : o.conn,
    cash: { reason: null, total: cash === null ? null : 1, totalText: cash, asOf: o.cashAsOf ?? null, accounts: o.shared ? [{ name: "Op", bookBalance: 1, shared: true }] : [], unmapped: o.cashUnmapped ?? 0 },
    ar: { reason: null, over30: ar === null ? null : 1, over30Text: ar, invoices: 1, unmapped: o.arUnmapped ?? 0 },
    pnl: { reason: null, income: 1, expenses: 1, net: net === null ? null : 1, netText: net, start: o.start === undefined ? "2026-11-01" : o.start, end: o.end === undefined ? "2026-11-12" : o.end, method: o.method === undefined ? "accrual" : o.method, partial: o.partial ?? false, asOf: o.pnlAsOf ?? null },
  };
};
const row = (laneId: string, laneName: string, f: Ok = view()): SumRow => ({ laneId, laneName, finance: f });
const A = (f?: Ok) => row("AA", "Alpha Co", f);
const B = (f?: Ok) => row("BB", "Beta Co", f);
const shownCols = (rows: SumRow[]) => {
  const s = sumShown(rows);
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
  it("property: for random pairs of 2-decimal texts the shown sum equals the BigInt sum", () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const text = () => {
      const digits = Math.floor(rnd() * 13) + 1;
      let whole = "";
      for (let i = 0; i < digits; i++) whole += String(Math.floor(rnd() * 10));
      whole = whole.replace(/^0+(?=\d)/, "");
      const dec = rnd() < 0.5 ? "" : `.${String(Math.floor(rnd() * 100)).padStart(2, "0")}`;
      return `${rnd() < 0.3 ? "-" : ""}${whole}${dec}`;
    };
    for (let i = 0; i < 300; i++) {
      const x = text();
      const y = text();
      const expected = formatCents((centsOf(x) ?? BigInt(0)) + (centsOf(y) ?? BigInt(0)));
      expect(shownCols([A(view({ cash: x })), B(view({ cash: y }))])[0], `${x} + ${y}`).toBe(expected);
    }
  });
});

describe("the sum row's values", () => {
  it("adds each column, as-of is the earliest summed time, P&L carries the month, nothing else shown", () => {
    const s = sumShown([A(view({ cash: "100.00", cashAsOf: "2026-11-12T16:00:00Z" })), B(view({ cash: "50.25", cashAsOf: "2026-11-12T14:00:00Z" }))]);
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
  it("2: no as-of time", () => {
    expect(shownCols([A(view({ asOf: null })), B()])).toEqual(["Sum not shown: no as-of time for Alpha Co", "Sum not shown: no as-of time for Alpha Co", "Sum not shown: no as-of time for Alpha Co"]);
    expect(cash([A(view({ asOf: null, cashAsOf: T })), B()])).toBe("$200.00"); // cash.asOf ?? asOf, as the card chooses
  });
  it("3: the as-of times are on different New York calendar days (test 29)", () => {
    expect(cash([A(view({ cashAsOf: "2026-11-12T20:00:00Z" })), B(view({ cashAsOf: "2026-11-13T20:00:00Z" }))])).toBe("Sum not shown: the figures are not from the same day");
    expect(cash([A(view({ cashAsOf: "2026-11-12T20:00:00Z" })), B(view({ cashAsOf: "2026-11-13T03:00:00Z" }))])).toBe("$200.00"); // 10 PM ET the same day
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
    expect(shownCols([A(), B(view({ arUnmapped: 1, partial: true }))])).toEqual(["$200.00", "Sum not shown: Beta Co excludes 1 invoice with no company", "Sum not shown: Beta Co excludes payroll accounts"]);
    expect(cash([A(view({ cashUnmapped: 1 })), B(view({ cashUnmapped: 3 }))])).toBe("Sum not shown: Alpha Co excludes 1 unmapped account and Beta Co excludes 3 unmapped accounts");
  });
  it("8: the connection needs attention", () => {
    expect(cash([A(view({ conn: "reconnect_required" })), B()])).toBe("Sum not shown: Alpha Co's QuickBooks figures may be out of date");
    expect(cash([A(), B(view({ conn: "degraded" }))])).toBe("Sum not shown: Beta Co's QuickBooks figures may be out of date");
    expect(cash([A(view({ conn: "degraded" })), B(view({ conn: "reconnect_required" }))])).toBe("Sum not shown: Alpha Co's and Beta Co's QuickBooks figures may be out of date");
  });
  it("order: 1 before 2 before 3 before 4 before 5 before 6 before 7 before 8", () => {
    const base: Over = { conn: "degraded", cashUnmapped: 1, shared: true, method: "cash", start: "2026-10-01", cashAsOf: "2026-11-14T15:00:00Z" };
    const run = (o: Over, third: Ok | null = null) => shownCols([A(third ?? view({ ...base, ...o })), B(view({ pnlAsOf: "2026-11-13T15:00:00Z" }))]);
    // 8 only -> 7 -> 6 -> 3 -> 2 -> 1, peeling the higher-priority condition on at a time
    expect(run({})[0]).toBe("Sum not shown: the figures are not from the same day"); // 3 beats 6, 7, 8
    expect(run({ cashAsOf: null })[0]).toBe("Sum not shown: a bank account is shared between companies"); // 6 beats 7, 8 (same day now)
    expect(run({ cashAsOf: null, shared: false })[0]).toBe("Sum not shown: Alpha Co excludes 1 unmapped account");
    expect(run({ cashAsOf: null, shared: false, cashUnmapped: 0 })[0]).toBe("Sum not shown: Alpha Co's QuickBooks figures may be out of date");
    // P&L: months (4) before methods (5) before caveat (7)
    const p = (o: Over) => shownCols([A(view({ ...o })), B()])[2];
    expect(p({ start: "2026-10-01", method: "cash", partial: true })).toBe("Sum not shown: the months differ");
    expect(p({ method: "cash", partial: true, conn: "degraded" })).toBe("Sum not shown: the accounting methods differ");
    expect(p({ partial: true, conn: "degraded" })).toBe("Sum not shown: Alpha Co excludes payroll accounts");
    // 2 before 3, 1 before 2
    expect(shownCols([A(view({ asOf: null })), B(view({ asOf: "2026-11-20T15:00:00Z" }))])[1]).toBe("Sum not shown: no as-of time for Alpha Co");
    expect(shownCols([A(view({ asOf: null, ar: null })), B()])[1]).toBe("Sum not shown: no figure for Alpha Co");
    expect(shownCols([A({ state: "no_data", asOf: null } as unknown as Ok), B()])[0]).toBe("Sum not shown: no figure for Alpha Co");
  });
});

describe("source", () => {
  it("group-money-sum.ts has no Number(, parseFloat, parseInt, Math. or unary plus on figure text, no I/O, no clock, no log", () => {
    const src = readFileSync(resolve(__dirname, "group-money-sum.ts"), "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const bad of [/\bNumber\s*\(/, /\bparseFloat\b/, /\bparseInt\b/, /\bMath\s*\./, /(?:^|[=(,:?&|]\s*)\+\s*[A-Za-z_(]/m, /\bDate\.now\b/, /\bnew Date\(\s*\)/, /\bconsole\b/, /\bfetch\b/, /\.rpc\b/]) expect(src, String(bad)).not.toMatch(bad);
  });
});
