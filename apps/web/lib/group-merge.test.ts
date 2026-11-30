// T-308 (spec 9.4, 13.2, 16 tests 7, 8): the merge of the companies' attention lists. Pure: the inputs are already-read results. Synthetic data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { laneConfigSchema } from "@nichols/core/lane-config";
import { analyzeDay, attentionBand, notableAhead, parseEvents, rankAttention, summarizeAhead, type AttentionRules, type AttentionThread, type ThreadRow } from "@nichols/briefing/domain";
import type { MailSection } from "./briefing";
import { chipLabel, dayKeyIn, mergeAhead, mergeAttention, mergeToday, type AttentionLane, type CalendarLane } from "./group-merge";

const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const CC = { laneId: "CC", laneName: "Gamma Co" };

let n = 0;
const row = (over: Partial<ThreadRow> = {}): ThreadRow => ({
  connectionId: "c1", threadKey: `t${String(++n)}`, messageId: `m${String(n)}`, fromAddress: "p@acme.example.test", fromName: "P", subject: "Hello", receivedAt: "2026-11-12T10:00:00Z", sourceUrl: null, labels: [],
  isImportant: false, lastIsOwner: false, ownerReplied: false, unreadCount: 1, inboundCount: 1, ...over,
});
type Over = { kind?: AttentionThread["kind"]; money?: "invoice" | null; deadline?: boolean; key?: string; at?: string };
const item = (o: Over = {}): AttentionThread => {
  const thread = row(o.at ? { receivedAt: o.at } : {});
  return { key: o.key ?? `c1:${thread.threadKey}`, kind: o.kind ?? "unread", flags: { vip: o.kind === "priority", money: o.money ?? null, deadline: o.deadline ?? false, waitingOnYou: false }, reason: "r", thread, replyable: true };
};
const mail = (fresh: AttentionThread[], extra: Partial<Extract<MailSection, { access: true }>> = {}): MailSection => ({ access: true, attention: fresh.slice(0, 5), more: Math.max(0, fresh.length - 5), fresh, stillWaiting: [], money: [], mailboxOf: { c1: "me@x.example.test" }, ...extra });
const lane = (c: { laneId: string; laneName: string }, m: MailSection, freshHours = 48): AttentionLane => ({ ...c, mail: m, freshHours });
const keysOf = (r: ReturnType<typeof mergeAttention>) => r.rows.map((x) => `${x.laneId}:${x.item.key}`);

describe("mergeAttention ordering (spec 9.4)", () => {
  it("band first, then the newest message, then the company's place in the group, then the company's own rank", () => {
    const a = [item({ kind: "unread", at: "2026-11-12T11:00:00Z", key: "a-unread-new" }), item({ kind: "waiting", at: "2026-11-12T08:00:00Z", key: "a-waiting" })];
    const b = [item({ kind: "priority", at: "2026-11-12T07:00:00Z", key: "b-vip-old" }), item({ kind: "unread", at: "2026-11-12T11:30:00Z", key: "b-unread-newer" }), item({ kind: "unread", at: "2026-11-12T11:00:00Z", key: "b-unread-tie" })];
    const r = mergeAttention([lane(AA, mail(a)), lane(BB, mail(b))]);
    expect(keysOf(r)).toEqual(["BB:b-vip-old", "AA:a-waiting", "BB:b-unread-newer", "AA:a-unread-new", "BB:b-unread-tie"]);
  });
  it("an exact tie goes to the earlier company in the group, then to the company's own rank", () => {
    const at = "2026-11-12T11:00:00Z";
    const a = [item({ at, key: "x" }), item({ at, key: "a" })];
    const b = [item({ at, key: "x" })];
    expect(keysOf(mergeAttention([lane(AA, mail(a)), lane(BB, mail(b))]))).toEqual(["AA:x", "AA:a", "BB:x"]);
    expect(keysOf(mergeAttention([lane(BB, mail(b)), lane(AA, mail(a))]))).toEqual(["BB:x", "AA:x", "AA:a"]);
  });
  it("the same item key in two companies is two rows (keys are unique only inside a company); nothing is merged away", () => {
    const at = "2026-11-12T11:00:00Z";
    const r = mergeAttention([lane(AA, mail([item({ at, key: "c1:t1" })])), lane(BB, mail([item({ at, key: "c1:t1" })]))]);
    expect(keysOf(r)).toEqual(["AA:c1:t1", "BB:c1:t1"]);
  });
  it("the deterministic result does not depend on the input arrays being re-ordered or mutated", () => {
    const a = Object.freeze([item({ key: "a1" }), item({ key: "a2", kind: "priority" })]) as AttentionThread[];
    const lanes = Object.freeze([lane(AA, mail(a)), lane(BB, mail([item({ key: "b1" })]))]);
    const one = keysOf(mergeAttention(lanes));
    expect(keysOf(mergeAttention(lanes))).toEqual(one);
    expect(a.map((x) => x.key)).toEqual(["a1", "a2"]);
  });
});

describe("mergeAttention cap and per-company counts", () => {
  it("shows at most 5; every unshown fresh item is counted under ITS company only", () => {
    const a = Array.from({ length: 6 }, (_, i) => item({ kind: "priority", at: `2026-11-12T0${String(i + 1)}:00:00Z`, key: `a${String(i)}` }));
    const b = Array.from({ length: 3 }, (_, i) => item({ kind: "unread", at: `2026-11-12T0${String(i + 1)}:00:00Z`, key: `b${String(i)}` }));
    const r = mergeAttention([lane(AA, mail(a)), lane(BB, mail(b))]);
    expect(r.rows).toHaveLength(5);
    expect(new Set(r.rows.map((x) => x.laneId))).toEqual(new Set(["AA"])); // all five from one company is allowed
    expect(r.moreIn).toEqual([{ ...AA, count: 1 }, { ...BB, count: 3 }]);
  });
  it("a company with nothing unshown has no 'more' entry; the cap is a parameter", () => {
    const r = mergeAttention([lane(AA, mail([item(), item(), item()]))], 2);
    expect(r.rows).toHaveLength(2);
    expect(r.moreIn).toEqual([{ ...AA, count: 1 }]);
    expect(mergeAttention([lane(AA, mail([item()]))]).moreIn).toEqual([]);
  });
  it("older 'still waiting' threads are counted per company", () => {
    const r = mergeAttention([lane(AA, mail([item()], { stillWaiting: [item(), item()] })), lane(BB, mail([item()])), lane(CC, mail([], { stillWaiting: [item()] }))]);
    expect(r.waitingIn).toEqual([{ ...AA, count: 2 }, { ...CC, count: 1 }]);
  });
  it("no total across companies appears anywhere in the result", () => {
    const r = mergeAttention([lane(AA, mail([item(), item()])), lane(BB, mail([item()]))]);
    expect(Object.keys(r).sort()).toEqual(["commonFreshHours", "contributing", "moreIn", "rows", "waitingIn"]);
  });
});

describe("mergeAttention companies that give nothing", () => {
  it("a company whose mail is not readable (no access, outage) contributes no row, count or window", () => {
    const r = mergeAttention([lane(AA, { access: false }, 12), lane(BB, mail([item({ key: "b1" })])), lane(CC, { access: false, unavailable: true })]);
    expect(keysOf(r)).toEqual(["BB:b1"]);
    expect(r.contributing).toEqual([BB]);
    expect(r.commonFreshHours).toBe(48);
    expect(r.moreIn).toEqual([]);
    expect(r.waitingIn).toEqual([]);
  });
  it("no company with mail: empty", () => {
    const r = mergeAttention([lane(AA, { access: false })]);
    expect(r).toEqual({ rows: [], moreIn: [], waitingIn: [], contributing: [], commonFreshHours: null });
  });
  it("the freshness window is common only when every contributing company has the same one", () => {
    expect(mergeAttention([lane(AA, mail([]), 48), lane(BB, mail([]), 48)]).commonFreshHours).toBe(48);
    expect(mergeAttention([lane(AA, mail([]), 48), lane(BB, mail([]), 72)]).commonFreshHours).toBeNull();
  });
});

describe("mergeAttention rows carry their own company's context", () => {
  it("mailbox, source and the several-mailboxes flag come from the row's OWN company", () => {
    const g = { provider: "google" as const, account: "a@x.example.test" };
    const a = item({ key: "a1" });
    const b = item({ key: "b1" });
    const r = mergeAttention([
      lane(AA, mail([a], { mailboxOf: { c1: "a@x.example.test", c2: "a2@x.example.test" }, sourceOf: { c1: g } })),
      lane(BB, mail([b], { mailboxOf: { c1: "b@y.example.test" } })),
    ]);
    const [ra, rb] = [r.rows.find((x) => x.laneId === "AA"), r.rows.find((x) => x.laneId === "BB")];
    expect(ra).toMatchObject({ mailbox: "a@x.example.test", showMailbox: true, labelled: true, source: g });
    expect(rb).toMatchObject({ mailbox: "b@y.example.test", showMailbox: false, labelled: false, source: undefined });
  });
});

describe("mergeAttention agrees with rankAttention (spec 9.4 step 2)", () => {
  const cfg = laneConfigSchema.shape.briefing.parse({});
  const rules: AttentionRules = { prioritySenders: ["boss@pubk.test"], freshHours: 48, deadlineSubjects: cfg.deadline_subjects, ownDomains: [], securitySubjects: cfg.security_subjects, securitySenders: cfg.security_senders, exclusions: cfg.exclusions, money: cfg.money };
  const now = new Date("2026-11-12T15:00:00Z");
  it("merging two companies' ranked lists gives the order rankAttention gives for the same rows ranked together (distinct times, no repeated-failure groups)", () => {
    const subjects = ["Hello", "Invoice 12 is due", "Contract deadline", "Lunch?", "Re: plan", "Renewal notice"];
    const senders = ["person@acme.example.test", "boss@pubk.test", "friend@home.example.test"];
    const rows: ThreadRow[] = [];
    for (let i = 0; i < 40; i++) {
      rows.push(row({ threadKey: `r${String(i)}`, messageId: `rm${String(i)}`, subject: subjects[(i * 7) % subjects.length] ?? "Hello", fromAddress: senders[(i * 5) % senders.length] ?? "p@a.test", receivedAt: new Date(now.getTime() - (i + 1) * 17 * 60_000).toISOString(), unreadCount: i % 3 === 0 ? 0 : 1, ownerReplied: i % 4 === 0, lastToOwner: i % 2 === 0, isAuthPass: true }));
    }
    const left = rows.filter((_, i) => i % 2 === 0);
    const right = rows.filter((_, i) => i % 2 === 1);
    const together = rankAttention(rows, rules, now, 5).fresh;
    expect(together.length).toBeGreaterThan(10);
    const lanes = [lane(AA, mail(rankAttention(left, rules, now).fresh)), lane(BB, mail(rankAttention(right, rules, now).fresh))];
    const merged = mergeAttention(lanes, 1000).rows.map((r) => r.item.key);
    expect(merged).toEqual(together.map((x) => x.key));
    // and the band that decides the order is the exported function's
    expect(mergeAttention(lanes, 1000).rows.map((r) => attentionBand(r.item))).toEqual(together.map(attentionBand));
  });
});

// ---------------------------------------------------------------------------------------------------------------- Today and the next 7 days (T-309)

type Ev = { title: string; start: string; end: string; id?: string; allDay?: boolean; url?: string; declined?: boolean };
const events = (list: Ev[]) =>
  parseEvents(
    list.map((e, i) => ({
      calendar_id: "primary", event_id: e.id ?? `e${String(i)}`, title: e.title, start_at: e.start, end_at: e.end, ...(e.allDay ? { all_day: true, start_date: e.start.slice(0, 10), end_date: "2026-11-13" } : {}),
      ...(e.url ? { online_meeting_url: e.url } : {}), attendees: e.declined ? [{ email: "me@x.example.test", response: "declined" }] : [],
    })),
  );
const owners = new Set(["me@x.example.test"]);
const internal = new Set(["x.example.test"]);
const today = (c: { laneId: string; laneName: string }, list: Ev[]): CalendarLane => ({ ...c, calendar: { access: true, today: analyzeDay(events(list), owners, internal), ahead: [], owners: [...owners] } });
const ahead = (c: { laneId: string; laneName: string }, list: Ev[]): CalendarLane => {
  const ev = events(list);
  return { ...c, calendar: { access: true, today: [], ahead: notableAhead(ev, owners, internal), owners: [...owners], aheadSummary: summarizeAhead(ev, owners) } };
};
const titles = (rows: { event: { title: string } }[]) => rows.map((r) => r.event.title);
const T = (h: number, m = 0) => `2026-11-12T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;

describe("mergeToday (spec 9.5, P-6)", () => {
  it("the same invitation (same title and times) is ONE row with both companies, the first company in the group as the primary", () => {
    const rows = mergeToday([today(AA, [{ title: "Board", start: T(14), end: T(15) }]), today(BB, [{ title: "Board", start: T(14), end: T(15) }])]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.companies).toEqual([AA, BB]);
    expect(rows[0]?.overlapsWith).toEqual([]);
    expect(mergeToday([today(BB, [{ title: "Board", start: T(14), end: T(15) }]), today(AA, [{ title: "Board", start: T(14), end: T(15) }])])[0]?.companies).toEqual([BB, AA]);
  });
  it("two different meeting links make two meetings, so two rows (spec 15 item 6); one link missing is still one invitation", () => {
    const two = mergeToday([today(AA, [{ title: "Sync", start: T(14), end: T(15), url: "https://m.example.test/a" }]), today(BB, [{ title: "Sync", start: T(14), end: T(15), url: "https://m.example.test/b" }])]);
    expect(two).toHaveLength(2);
    const one = mergeToday([today(AA, [{ title: "Sync", start: T(14), end: T(15), url: "https://m.example.test/a" }]), today(BB, [{ title: "Sync", start: T(14), end: T(15) }])]);
    expect(one).toHaveLength(1);
  });
  it("three companies, one invitation: A has a link, B none, C a different link. The rows do not depend on the order of the companies (B is ambiguous, so it is not guessed into one)", () => {
    const mk = (c: typeof AA, url?: string): CalendarLane => today(c, [{ title: "Sync", start: T(14), end: T(15), ...(url ? { url } : {}) }]);
    const A = () => mk(AA, "https://m.example.test/x");
    const B = () => mk(BB);
    const C = () => mk(CC, "https://m.example.test/y");
    const shape = (lanes: CalendarLane[]) => mergeToday(lanes).map((r) => r.companies.map((c) => c.laneId).sort().join("+")).sort();
    for (const order of [[A, B, C], [A, C, B], [B, A, C], [B, C, A], [C, A, B], [C, B, A]]) expect(shape(order.map((f) => f())), order.map((f) => f().laneName).join(",")).toEqual(["AA", "BB", "CC"]);
    // with one link only the link-less event joins it, in every order; two link-less events with no link anywhere form one row
    const D = () => mk(CC, "https://m.example.test/x");
    for (const order of [[A, B, D], [D, B, A], [B, A, D]]) expect(shape(order.map((f) => f())), "same link twice").toEqual(["AA+BB+CC"]);
    expect(shape([mk(AA), mk(BB), mk(CC)])).toEqual(["AA+BB+CC"]);
    expect(shape([mk(AA, "https://m.example.test/x"), mk(BB)])).toEqual(["AA+BB"]);
  });
  it("an event with an unparsable start does not make the sort undefined: the other rows keep their order, the bad one sorts first", () => {
    const good = today(AA, [{ title: "Late", start: T(18), end: T(19) }, { title: "Early", start: T(9), end: T(10) }]);
    const bad = today(BB, [{ title: "Broken", start: T(12), end: T(13) }]);
    if (bad.calendar.access) bad.calendar.today = bad.calendar.today.map((e) => ({ ...e, startAt: "not a date", endAt: "not a date" }));
    expect(titles(mergeToday([good, bad]))).toEqual(["Broken", "Early", "Late"]);
  });
  it("two different overlapping meetings in two companies each carry the other company; a timed and an all-day event do not overlap", () => {
    const rows = mergeToday([
      today(AA, [{ title: "A call", start: T(14), end: T(15) }, { title: "Holiday", start: "2026-11-12T00:00:00Z", end: "2026-11-13T00:00:00Z", allDay: true }]),
      today(BB, [{ title: "B call", start: T(14, 30), end: T(15, 30) }, { title: "B later", start: T(18), end: T(19) }]),
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.event.title, r]));
    expect(by["A call"]?.overlapsWith).toEqual([BB]);
    expect(by["B call"]?.overlapsWith).toEqual([AA]);
    expect(by["Holiday"]?.overlapsWith).toEqual([]);
    expect(by["B later"]?.overlapsWith).toEqual([]);
  });
  it("back-to-back (end equals start) is not an overlap, as in analyzeDay", () => {
    const rows = mergeToday([today(AA, [{ title: "A", start: T(14), end: T(15) }]), today(BB, [{ title: "B", start: T(15), end: T(16) }])]);
    expect(rows.map((r) => r.overlapsWith)).toEqual([[], []]);
  });
  it("a clash inside one company is that company's own flag, not a cross-company one", () => {
    const rows = mergeToday([today(AA, [{ title: "A1", start: T(14), end: T(15) }, { title: "A2", start: T(14, 30), end: T(15, 30) }])]);
    expect(rows.map((r) => r.overlapsWith)).toEqual([[], []]);
    expect(rows.every((r) => "clashesWith" in r.event && r.event.clashesWith.length === 1)).toBe(true);
  });
  it("an event shared by two companies that overlaps a third company's meeting names only the third", () => {
    const rows = mergeToday([today(AA, [{ title: "Shared", start: T(14), end: T(15) }]), today(BB, [{ title: "Shared", start: T(14), end: T(15) }]), today(CC, [{ title: "C call", start: T(14, 30), end: T(16) }])]);
    const by = Object.fromEntries(rows.map((r) => [r.event.title, r]));
    expect(by["Shared"]?.overlapsWith).toEqual([CC]);
    expect(by["C call"]?.overlapsWith).toEqual([AA, BB]);
  });
  it("sort: all-day first, then start, then end, then the company's place in the group, then the key", () => {
    const rows = mergeToday([
      today(AA, [{ title: "A 10", start: T(10), end: T(11) }, { title: "A 12 long", start: T(12), end: T(14) }]),
      today(BB, [{ title: "B 12 short", start: T(12), end: T(13) }, { title: "B all day", start: "2026-11-12T00:00:00Z", end: "2026-11-13T00:00:00Z", allDay: true }, { title: "B 10 tie", start: T(10), end: T(11), url: "https://m.example.test/b" }]),
    ]);
    expect(titles(rows)).toEqual(["B all day", "A 10", "B 10 tie", "B 12 short", "A 12 long"]);
  });
  it("a company that is not readable, or with no events, contributes nothing; no companies: empty", () => {
    expect(mergeToday([{ ...AA, calendar: { access: false } }, { ...BB, calendar: { access: false, unavailable: true } }])).toEqual([]);
    expect(titles(mergeToday([{ ...AA, calendar: { access: false } }, today(BB, [{ title: "B", start: T(10), end: T(11) }])]))).toEqual(["B"]);
    expect(mergeToday([])).toEqual([]);
  });
  it("declined events never arrive (analyzeDay drops them inside the company)", () => {
    expect(mergeToday([today(AA, [{ title: "Said no", start: T(10), end: T(11), declined: true }])])).toEqual([]);
  });
});

describe("mergeAhead (spec 9.5, P-7)", () => {
  const ext = (title: string, d: number, extra: Partial<Ev> = {}): Ev => ({ title, start: `2026-11-${String(d)}T15:00:00Z`, end: `2026-11-${String(d)}T16:00:00Z`, allDay: false, ...extra });
  const hol = (title: string, d: number): Ev => ({ title, start: `2026-11-${String(d)}T00:00:00Z`, end: `2026-11-${String(d + 1)}T00:00:00Z`, allDay: true });
  it("sorted by start, the same all-day invitation once with both companies, at most 8 shown, the rest counted per company", () => {
    const a = ahead(AA, [hol("Holiday", 19), ...[13, 14, 15, 16, 17].map((d) => hol(`A day ${String(d)}`, d))]);
    const b = ahead(BB, [hol("Holiday", 19), ...[13, 14, 15, 16, 17].map((d) => hol(`B day ${String(d)}`, d)), hol("B last", 20)]);
    const m = mergeAhead([a, b]);
    expect(m.rows).toHaveLength(8);
    expect(titles(m.rows)).toEqual(["A day 13", "B day 13", "A day 14", "B day 14", "A day 15", "B day 15", "A day 16", "B day 16"]);
    expect(m.rows.every((r) => r.companies.length === 1)).toBe(true);
    expect(m.moreIn).toEqual([{ ...AA, count: 2 }, { ...BB, count: 3 }]); // A: day 17 and the holiday; B: day 17, the holiday and last (the shared holiday counts for each)
  });
  it("an event with an unparsable start does not make the sort undefined: the other rows keep their order, the bad one sorts first", () => {
    const bad = ahead(BB, [hol("Broken", 20)]);
    if (bad.calendar.access) bad.calendar.ahead = bad.calendar.ahead.map((e) => ({ ...e, startAt: "not a date" }));
    expect(titles(mergeAhead([ahead(AA, [hol("Late", 22), hol("Early", 16)]), bad]).rows)).toEqual(["Broken", "Early", "Late"]);
  });
  it("the shared holiday is one row with both companies", () => {
    const m = mergeAhead([ahead(AA, [hol("Holiday", 19)]), ahead(BB, [hol("Holiday", 19)])]);
    expect(m.rows).toHaveLength(1);
    expect(m.rows[0]?.companies).toEqual([AA, BB]);
  });
  it("the header numbers are each company's own, never added up", () => {
    const m = mergeAhead([ahead(AA, [ext("a1", 16), ext("a2", 17)]), ahead(BB, [ext("b1", 16)])]);
    expect(m.perCompany).toEqual([{ ...AA, meetings: 2, clashes: 0 }, { ...BB, meetings: 1, clashes: 0 }]);
    expect(Object.keys(m).sort()).toEqual(["moreIn", "perCompany", "rows"]);
  });
  it("an unreadable company has no row and no header entry", () => {
    const m = mergeAhead([{ ...AA, calendar: { access: false } }, ahead(BB, [hol("B holiday", 16)])]);
    expect(titles(m.rows)).toEqual(["B holiday"]);
    expect(m.perCompany.map((p) => p.laneId)).toEqual(["BB"]);
  });
  it("the same event title at different times is two rows", () => {
    expect(mergeAhead([ahead(AA, [hol("Day off", 16)]), ahead(BB, [hol("Day off", 17)])]).rows).toHaveLength(2);
  });
});

describe("dayKeyIn", () => {
  it("is the calendar day in the zone (evening Eastern is still that day; the UTC date has moved on)", () => {
    expect(dayKeyIn({ startAt: "2026-11-13T02:30:00Z", allDay: false, startDate: null }, "America/New_York")).toBe("2026-11-12");
    expect(dayKeyIn({ startAt: "2026-11-12T14:00:00Z", allDay: false, startDate: null }, "America/New_York")).toBe("2026-11-12");
  });
  it("an all-day event keeps its own date; the DST change day is the same day", () => {
    expect(dayKeyIn({ startAt: "2026-11-12T05:00:00Z", allDay: true, startDate: "2026-11-12" }, "America/New_York")).toBe("2026-11-12");
    expect(dayKeyIn({ startAt: "2026-11-01T05:30:00Z", allDay: false, startDate: null }, "America/New_York")).toBe("2026-11-01");
  });
});

describe("chipLabel (spec 15 item 1)", () => {
  it("the name alone; the code in parentheses only when two companies share a name", () => {
    expect(chipLabel(AA, [AA, BB])).toBe("Alpha Co");
    const twin = { laneId: "DD", laneName: "Alpha Co" };
    expect(chipLabel(AA, [AA, twin])).toBe("Alpha Co (AA)");
    expect(chipLabel(twin, [AA, twin])).toBe("Alpha Co (DD)");
  });
});

describe("group-merge.ts is pure", () => {
  it("reads no clock, no randomness, no I/O and imports no lane code", () => {
    const src = readFileSync(`${__dirname}/group-merge.ts`, "utf8").replace(/\/\/.*$/gm, "");
    expect(src).not.toMatch(/Date\.now|new Date\(\s*\)|Math\.random|\bawait\b|\basync\b|\bfetch\b|console\./);
    const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(imports).toEqual(["@nichols/briefing/domain", "./briefing", "./calendar-page", "./combined-summary", "./group-home", "./group-sections", "./inbox", "./home-text", "./news-time"]);
    expect(src).not.toMatch(/\.(rpc|from|schema)\s*\(/);
  });
});
