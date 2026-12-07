import { describe, expect, it } from "vitest";
import { ACTION_TYPES, laneConfigSchema, mondaySchema, parseLaneConfig } from "./index";

const PLAIN = { enabled_modules: ["finance"], mailboxes: ["ops@example.test"] };

// Synthetic ids and names only (CLAUDE.md rule 10).
const board = (id: string, name = "Board " + id) => ({ id, name });
const dash = (over: Record<string, unknown> = {}) => ({
  id: "main",
  name: "Main",
  sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: [board("9000000001"), board("9000000002")] }] }],
  ...over,
});
const ok = (over: Record<string, unknown> = {}) => ({ enabled: true, dashboards: [dash()], ...over });
const bad = (m: unknown) => expect(mondaySchema.safeParse(m).success).toBe(false);

describe("monday section (T-377)", () => {
  it("is optional: a stored row without it parses unchanged", () => {
    expect(parseLaneConfig({}).monday).toBeUndefined();
  });
  it("applies every default", () => {
    const m = mondaySchema.parse({});
    expect(m).toEqual({
      enabled: false,
      show_on_company_page: true,
      workspaces: [],
      discovery: false,
      dashboards: [],
      hidden_board_ids: [],
      skipped_group_titles: ["Project Summary"],
      done_labels: ["Done", "Complete", "Completed"],
      archive_labels: ["Archive", "Archived"],
      refresh_seconds: 60,
      idle_pause_minutes: 10,
      daily_call_budget: 500,
    });
    const d = mondaySchema.parse(ok()).dashboards[0];
    expect(d).toMatchObject({ icon: "dashboard", folder_id: null, new_boards_section: "New Boards", no_due_dates: false, all_columns: false, owners_only: false, default_ranks: [] });
  });
  it("is parsed inside the whole config", () => {
    expect(laneConfigSchema.parse({ monday: ok() }).monday?.dashboards).toHaveLength(1);
  });
  it("rejects unknown keys at every level", () => {
    bad(ok({ extra: 1 }));
    bad(ok({ dashboards: [dash({ extra: 1 })] }));
    bad(ok({ workspaces: [{ id: "1", discover: true, extra: 1 }] }));
    bad(ok({ dashboards: [dash({ sections: [{ title: "A", extra: 1, companies: [{ name: "x", boards: [board("1")] }] }] })] }));
    bad(ok({ dashboards: [dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [{ id: "1", name: "n", extra: 1 }] }] }] })] }));
  });
  it("needs 1..30 dashboards when enabled, and allows none when disabled", () => {
    bad({ enabled: true });
    bad({ enabled: true, dashboards: [] });
    expect(mondaySchema.safeParse({ enabled: false, dashboards: [] }).success).toBe(true);
    const many = (n: number) => Array.from({ length: n }, (_, i) => dash({ id: `d${String(i)}`, sections: [{ title: "A", companies: [{ name: "x", boards: [board(String(100 + i))] }] }] }));
    expect(mondaySchema.safeParse(ok({ dashboards: many(30) })).success).toBe(true);
    bad(ok({ dashboards: many(31) }));
  });
  it("checks dashboard ids: slug, unique", () => {
    for (const id of ["", "Main", "a_b", "a b", "x".repeat(41)]) bad(ok({ dashboards: [dash({ id })] }));
    expect(mondaySchema.safeParse(ok({ dashboards: [dash({ id: "x".repeat(40) })] })).success).toBe(true);
    bad(ok({ dashboards: [dash(), dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [board("9000000009")] }] }] })] }));
  });
  it("default_dashboard must name a dashboard of the list", () => {
    expect(mondaySchema.safeParse(ok({ default_dashboard: "main" })).success).toBe(true);
    bad(ok({ default_dashboard: "other" }));
  });
  it("refuses the same board twice in its own dashboards (same dashboard or two)", () => {
    bad(ok({ dashboards: [dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [board("1"), board("1")] }, { name: "y", boards: [board("2")] }] }] })] }));
    const other = dash({ id: "second", sections: [{ title: "A", companies: [{ name: "x", boards: [board("9000000001")] }] }] });
    bad(ok({ dashboards: [dash(), other] }));
  });
  it("bounds ids: digits 1..20", () => {
    for (const id of ["", "12a", "1".repeat(21), " 1"]) bad(ok({ dashboards: [dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [board(id)] }] }] })] }));
    expect(mondaySchema.safeParse(ok({ dashboards: [dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [board("1".repeat(20))] }] }] })] })).success).toBe(true);
    bad(ok({ hidden_board_ids: ["abc"] }));
    bad(ok({ dashboards: [dash({ folder_id: "abc" })] }));
    expect(mondaySchema.safeParse(ok({ dashboards: [dash({ folder_id: "9100000001" })] })).success).toBe(true);
  });
  it("bounds workspaces (max 10, unique, digit ids)", () => {
    const w = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(900 + i), discover: i % 2 === 0 }));
    expect(mondaySchema.safeParse(ok({ workspaces: w(10) })).success).toBe(true);
    bad(ok({ workspaces: w(11) }));
    bad(ok({ workspaces: [{ id: "x", discover: true }] }));
    bad(ok({ workspaces: [{ id: "5", discover: true }, { id: "5", discover: false }] }));
    bad(ok({ workspaces: [{ id: "5" }] }));
  });
  it("bounds the lists and their texts", () => {
    const n = (k: number, f: (i: number) => string) => Array.from({ length: k }, (_, i) => f(i));
    expect(mondaySchema.safeParse(ok({ hidden_board_ids: n(200, (i) => String(i + 1)) })).success).toBe(true);
    bad(ok({ hidden_board_ids: n(201, (i) => String(i + 1)) }));
    expect(mondaySchema.safeParse(ok({ skipped_group_titles: n(20, (i) => `g${String(i)}`) })).success).toBe(true);
    bad(ok({ skipped_group_titles: n(21, (i) => `g${String(i)}`) }));
    bad(ok({ skipped_group_titles: [""] }));
    bad(ok({ skipped_group_titles: ["x".repeat(101)] }));
    expect(mondaySchema.safeParse(ok({ done_labels: n(10, (i) => `d${String(i)}`) })).success).toBe(true);
    bad(ok({ done_labels: n(11, (i) => `d${String(i)}`) }));
    bad(ok({ done_labels: ["x".repeat(51)] }));
    expect(mondaySchema.safeParse(ok({ archive_labels: n(5, (i) => `a${String(i)}`) })).success).toBe(true);
    bad(ok({ archive_labels: n(6, (i) => `a${String(i)}`) }));
    bad(ok({ archive_labels: [""] }));
  });
  it("bounds a dashboard: icon enum, texts, default_ranks, sections", () => {
    bad(ok({ dashboards: [dash({ icon: "rocket" })] }));
    expect(mondaySchema.safeParse(ok({ dashboards: [dash({ icon: "compass" })] })).success).toBe(true);
    bad(ok({ dashboards: [dash({ name: "" })] }));
    bad(ok({ dashboards: [dash({ name: "x".repeat(81) })] }));
    bad(ok({ dashboards: [dash({ new_boards_section: "" })] }));
    bad(ok({ dashboards: [dash({ new_boards_section: "x".repeat(81) })] }));
    const fifty = Array.from({ length: 50 }, (_, i) => String(i + 1));
    const dashOf = (ids: string[], over: Record<string, unknown> = {}) => dash({ sections: [{ title: "A", companies: [{ name: "x", boards: ids.map((i) => board(i)) }] }], ...over });
    expect(mondaySchema.safeParse(ok({ dashboards: [dashOf(fifty, { default_ranks: fifty })] })).success).toBe(true);
    bad(ok({ dashboards: [dashOf([...fifty, "51"], { default_ranks: [...fifty, "51"] })] }));
    bad(ok({ dashboards: [dash({ sections: [] })] }));
    bad(ok({ dashboards: [dash({ sections: Array.from({ length: 11 }, (_, i) => ({ title: "S", companies: [{ name: "c", boards: [board(String(i + 1))] }] })) })] }));
    bad(ok({ dashboards: [dash({ sections: [{ title: "A", companies: [] }] })] }));
    bad(ok({ dashboards: [dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [] }] }] })] }));
    bad(ok({ dashboards: [dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [board("1", "x".repeat(121))] }] }] })] }));
    bad(ok({ dashboards: [dash({ sections: [{ title: "A", companies: Array.from({ length: 31 }, (_, i) => ({ name: "c", boards: [board(String(i + 1))] })) }] })] }));
  });
  it("ids have no leading zero and at most 20 digits (a board cannot be claimed as 12 and 012)", () => {
    const inBoard = (id: string) => ok({ dashboards: [dash({ sections: [{ title: "A", companies: [{ name: "x", boards: [board(id)] }] }] })] });
    for (const id of ["0", "012", "1".repeat(21)]) {
      bad(inBoard(id));
      bad(ok({ hidden_board_ids: [id] }));
      bad(ok({ workspaces: [{ id, discover: true }] }));
      bad(ok({ dashboards: [dash({ folder_id: id })] }));
      bad(ok({ dashboards: [dash({ default_ranks: [id] })] }));
    }
    expect(mondaySchema.safeParse(inBoard("10")).success).toBe(true);
  });
  it("a dashboard holds at most 500 boards (all sections and companies together)", () => {
    const companies = (n: number) =>
      Array.from({ length: Math.ceil(n / 50) }, (_, k) => ({ name: `c${String(k)}`, boards: Array.from({ length: Math.min(50, n - k * 50) }, (_, i) => board(String(1 + k * 50 + i))) }));
    const d = (n: number) => dash({ sections: [{ title: "A", companies: companies(n) }] });
    expect(mondaySchema.safeParse(ok({ dashboards: [d(500)] })).success).toBe(true);
    expect(mondaySchema.safeParse(ok({ dashboards: [d(501)] })).success).toBe(false);
  });
  it("two dashboards may not share a folder_id; default_ranks unique and of the same dashboard; hidden unique and not configured", () => {
    const second = (over: Record<string, unknown>) => dash({ id: "second", sections: [{ title: "A", companies: [{ name: "x", boards: [board("9000000005")] }] }], ...over });
    bad(ok({ dashboards: [dash({ folder_id: "9100000001" }), second({ folder_id: "9100000001" })] }));
    expect(mondaySchema.safeParse(ok({ dashboards: [dash({ folder_id: "9100000001" }), second({ folder_id: "9100000002" })] })).success).toBe(true);
    expect(mondaySchema.safeParse(ok({ dashboards: [dash({ folder_id: null }), second({ folder_id: null })] })).success).toBe(true);
    bad(ok({ dashboards: [dash({ default_ranks: ["9000000001", "9000000001"] })] }));
    bad(ok({ dashboards: [dash({ default_ranks: ["9000000005"] }), second({})] })); // a board of another dashboard
    expect(mondaySchema.safeParse(ok({ dashboards: [dash({ default_ranks: ["9000000002", "9000000001"] })] })).success).toBe(true);
    bad(ok({ hidden_board_ids: ["7", "7"] }));
    bad(ok({ hidden_board_ids: ["9000000001"] }));
    expect(mondaySchema.safeParse(ok({ hidden_board_ids: ["9000000099"] })).success).toBe(true);
  });
  it("booleans accept true, control characters are refused, default_dashboard needs the slug shape and a dashboard", () => {
    const t = mondaySchema.parse(ok({ show_on_company_page: true, discovery: true, dashboards: [dash({ no_due_dates: true, all_columns: true, owners_only: true })] }));
    expect(t).toMatchObject({ enabled: true, show_on_company_page: true, discovery: true });
    expect(t.dashboards[0]).toMatchObject({ no_due_dates: true, all_columns: true, owners_only: true });
    bad(ok({ dashboards: [dash({ name: "a\nb" })] }));
    bad(ok({ dashboards: [dash({ new_boards_section: "a\u0000b" })] }));
    bad(ok({ done_labels: ["a\u007f"] }));
    bad(ok({ default_dashboard: "Main" }));
    bad({ enabled: false, default_dashboard: "main" });
  });
  it("a settings row parses to the same output with and without the monday key (apart from the key)", () => {
    const without = parseLaneConfig(PLAIN);
    const withKey = parseLaneConfig({ ...PLAIN, monday: ok() });
    const { monday, ...rest } = withKey;
    expect(monday).toBeDefined();
    expect(rest).toEqual(without);
    expect(without.approvals.expire_after_hours).toEqual({ "email.save_draft": 72, "email.draft": 72, "email.send": 72, "monday.item": 168 });
  });
  it("the email.draft / email.save_draft rule still works beside the monday keys", () => {
    const a = laneConfigSchema.parse({ approvals: { expire_after_hours: { "email.draft": 10, "monday.item.update": 2 } } }).approvals.expire_after_hours;
    expect(a).toEqual({ "email.draft": 10, "email.save_draft": 10, "monday.item.update": 2 });
    expect(laneConfigSchema.safeParse({ approvals: { expire_after_hours: { "email.draft": 10, "email.save_draft": 11, "monday.item.update": 2 } } }).success).toBe(false);
  });
  it("refuses secret-like strings through parseLaneConfig", () => {
    expect(() => parseLaneConfig({ monday: ok({ done_labels: [["sk", "live", "abcdefghijklmnopqrstuvwxyz0123"].join("_")] }) })).toThrow();
  });
});

describe("approvals settings for Monday (T-377)", () => {
  it("monday_step_up_max_age_s: default 300, range 300..43200", () => {
    expect(laneConfigSchema.parse({}).approvals.monday_step_up_max_age_s).toBe(300);
    for (const v of [300, 43200]) expect(laneConfigSchema.safeParse({ approvals: { monday_step_up_max_age_s: v } }).success).toBe(true);
    for (const v of [299, 43201, 1.5, "300"]) expect(laneConfigSchema.safeParse({ approvals: { monday_step_up_max_age_s: v } }).success).toBe(false);
  });
  it("ACTION_TYPES carries the six monday.* keys and expire_after_hours accepts them", () => {
    const six = ["monday.item.update", "monday.item.move", "monday.item.archive", "monday.item.create", "monday.subitem.create", "monday.comment.create"];
    for (const k of six) {
      expect(ACTION_TYPES).toContain(k);
      expect(laneConfigSchema.parse({ approvals: { expire_after_hours: { [k]: 1 } } }).approvals.expire_after_hours[k as (typeof ACTION_TYPES)[number]]).toBe(1);
    }
    expect(laneConfigSchema.safeParse({ approvals: { expire_after_hours: { "monday.item.delete": 1 } } }).success).toBe(false);
  });
});

describe("monday call budget settings (T-378, spec 7.5)", () => {
  const edge = (key: string, lo: number, hi: number) => {
    for (const v of [lo, hi]) expect(mondaySchema.safeParse(ok({ [key]: v })).success).toBe(true);
    for (const v of [lo - 1, hi + 1, 0.5 + lo, "60", null, -1]) bad(ok({ [key]: v }));
  };
  it("refresh_seconds is an integer 30..900 (default 60)", () => edge("refresh_seconds", 30, 900));
  it("idle_pause_minutes is an integer 5..120 (default 10)", () => edge("idle_pause_minutes", 5, 120));
  it("daily_call_budget is an integer 100..25,000 (default 500)", () => edge("daily_call_budget", 100, 25000));
  it("takes the stored values", () => {
    expect(mondaySchema.parse(ok({ refresh_seconds: 120, idle_pause_minutes: 30, daily_call_budget: 4000 }))).toMatchObject({ refresh_seconds: 120, idle_pause_minutes: 30, daily_call_budget: 4000 });
  });
});
