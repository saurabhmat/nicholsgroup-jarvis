// T-318 (docs/specs/group-summary.md 5, 8): mergeSummaries, the pure merge of the companies' saved summaries. Synthetic companies only.
import { describe, expect, it } from "vitest";
import type { SavedBriefingView } from "./briefing";
import type { BriefingRead, LaneResult } from "./group-home";
import { mergeSummaries, summaryLanesOf, type SummaryLane } from "./group-merge";

const NOW = new Date("2026-11-12T13:00:00Z");
const TZ = "America/New_York";
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const CC = { laneId: "CC", laneName: "Gamma Co" };
const saved = (lines: string[], priorities: string[], over: Partial<SavedBriefingView> = {}): SavedBriefingView => ({
  id: "b", status: "ready", trigger: "manual", preparedAt: "2026-11-12T12:00:00Z", windowFrom: "2026-11-11T12:00:00Z", windowTo: "2026-11-12T12:00:00Z", lastFailedAt: null, lastRunAt: null, refs: [],
  content: { lines, attention: [], deadlines: [], priorities: priorities.map((text) => ({ text, reason: `why ${text}`, refs: [] })), replies: [], moreReplies: [], notes: [] },
  ...over,
});
const lane = (c: { laneId: string; laneName: string }, s: SavedBriefingView | null, state: SummaryLane["state"] = "ok"): SummaryLane => ({ ...c, state, saved: s, coverage: [] });

describe("mergeSummaries priorities", () => {
  it("round-robin by rank in company order, at most 5", () => {
    const m = mergeSummaries([lane(AA, saved([], ["a1", "a2", "a3"])), lane(BB, saved([], ["b1", "b2", "b3"]))], NOW, TZ);
    expect(m.priorities.map((p) => p.key)).toEqual(["AA:p1", "BB:p1", "AA:p2", "BB:p2", "AA:p3"]);
    expect(m.priorities.every((p) => p.companies.length === 1)).toBe(true);
  });
  it("a company with fewer priorities leaves its slots to the next rank", () => {
    const m = mergeSummaries([lane(AA, saved([], ["a1"])), lane(BB, saved([], ["b1", "b2", "b3"]))], NOW, TZ);
    expect(m.priorities.map((p) => p.key)).toEqual(["AA:p1", "BB:p1", "BB:p2", "BB:p3"]);
  });
  it("equal texts (NFKC, case, spaces) are drawn once with both companies; the first company's text is shown", () => {
    const m = mergeSummaries([lane(AA, saved([], ["Confirm  the Renewal"])), lane(BB, saved([], ["confirm the renewal", "b2"]))], NOW, TZ);
    expect(m.priorities).toHaveLength(2);
    expect(m.priorities[0]).toMatchObject({ text: "Confirm  the Renewal", companies: [AA, BB] });
    expect(m.priorities[1]?.companies).toEqual([BB]);
  });
  it("a row that stands for two companies shows no reason (no company's chip next to another company's wording); a row of one company keeps its own", () => {
    const m = mergeSummaries([lane(AA, saved([], ["Confirm the renewal", "a2"])), lane(BB, saved([], ["confirm the renewal", "b2"]))], NOW, TZ);
    expect(m.priorities.map((p) => [p.key, p.reason, p.companies.map((c) => c.laneId).join("+")])).toEqual([
      ["AA:p1", null, "AA+BB"],
      ["AA:p2", "why a2", "AA"],
      ["BB:p2", "why b2", "BB"],
    ]);
    // the same text twice inside ONE company is one row of that company and keeps its reason
    const one = mergeSummaries([lane(AA, saved([], ["x", "X"]))], NOW, TZ);
    expect(one.priorities.map((p) => [p.key, p.reason])).toEqual([["AA:p1", "why x"]]);
  });
  it("ranks 1 to 3 of each company are considered: a duplicate inside a company does not bring in its fourth", () => {
    const m = mergeSummaries([lane(AA, saved([], ["x", "X", "y", "z"])), lane(BB, saved([], ["x"]))], NOW, TZ);
    expect(m.priorities.map((p) => p.text)).toEqual(["x", "y"]);
  });
  it("a priority with a masked placeholder is dropped", () => {
    const m = mergeSummaries([lane(AA, saved([], ["Pay [amount] now", "Call the bank"]))], NOW, TZ);
    expect(m.priorities.map((p) => p.text)).toEqual(["Call the bank"]);
  });
  it("three companies, cap 5", () => {
    const m = mergeSummaries([lane(AA, saved([], ["a1", "a2"])), lane(BB, saved([], ["b1", "b2"])), lane(CC, saved([], ["c1", "c2"]))], NOW, TZ);
    expect(m.priorities.map((p) => p.key)).toEqual(["AA:p1", "BB:p1", "CC:p1", "AA:p2", "BB:p2"]);
    expect(m.across).toEqual([AA, BB, CC]);
  });
});

describe("mergeSummaries lines and status", () => {
  it("two lines per company, the rest as more; keys per company; placeholder sentences dropped", () => {
    const m = mergeSummaries([lane(AA, saved(["One.", "Two [amount] due.", "Three.", "Four."], []))], NOW, TZ);
    expect(m.parts[0]?.lines.map((l) => l.key)).toEqual(["AA:line0", "AA:line2"]);
    expect(m.parts[0]?.more.map((l) => l.text)).toEqual(["Four."]);
  });
  it("status: summary time, partial, newest failure, stale line named by company", () => {
    const l: SummaryLane = { ...lane(AA, saved(["x."], [], { status: "partial", lastFailedAt: "2026-11-12T12:30:00Z" })), coverage: [{ stream: "mail", state: "connected", lastSyncAt: "2026-11-09T12:00:00Z" } as never] };
    const s = mergeSummaries([l], NOW, TZ).parts[0]?.status;
    expect(s?.summaryAt).toBe("Summary at 7:00 AM");
    expect(s?.partial).toBe(true);
    expect(s?.failedLine).toMatch(/^A newer attempt at .* could not be prepared/);
    expect(s?.staleLine).toMatch(/^Alpha Co: Mail was last synced 3 days/); // the company's own line, named by the company
  });
  it("the stale line: a summary prepared more than a day ago says so, named by its company; a fresh one has none", () => {
    const old = mergeSummaries([lane(AA, saved(["x."], [], { preparedAt: "2026-11-10T12:00:00Z" })), lane(BB, saved(["y."], []))], NOW, TZ);
    expect(old.parts[0]?.status.staleLine).toMatch(/^Alpha Co: This summary was prepared .*out of date\.$/);
    expect(old.parts[1]?.status.staleLine).toBeNull();
    expect(JSON.stringify(old.parts[0]?.status)).not.toMatch(/Beta/);
  });
  it("a line that is several sentences stays one unit (lines are the unit, as on company Home); a summary with no surviving line still gives its part", () => {
    const m = mergeSummaries([lane(AA, saved(["One. Two. Three.", "Four."], [])), lane(BB, saved(["[amount] only."], []))], NOW, TZ);
    expect(m.parts[0]?.lines.map((l) => l.text)).toEqual(["One. Two. Three.", "Four."]);
    expect(m.parts[0]?.more).toEqual([]);
    expect(m.parts[1]).toMatchObject({ company: BB, lines: [], more: [] });
    expect(m.parts[1]?.status.summaryAt).toBe("Summary at 7:00 AM");
    expect(m.across.map((c) => c.laneId)).toEqual(["AA", "BB"]);
  });
  it("companies without text come after, in group order, each with its state", () => {
    const m = mergeSummaries([lane(AA, null), lane(BB, saved(["b."], ["b1"])), lane(CC, saved(["x"], []) && { ...saved([], []), status: "failed" }), lane({ laneId: "DD", laneName: "Delta Co" }, null, "failed_read")], NOW, TZ);
    expect(m.parts.map((p) => p.company.laneId)).toEqual(["BB"]);
    expect(m.without.map((w) => `${w.company.laneId}:${w.kind}`)).toEqual(["AA:none", "CC:failed", "DD:unreadable"]);
    expect(m.across).toEqual([BB]);
  });
  it("one company only", () => {
    const m = mergeSummaries([lane(AA, saved(["a."], ["a1"]))], NOW, TZ);
    expect(m.across).toEqual([AA]);
    expect(m.priorities).toHaveLength(1);
  });
});

describe("summaryLanesOf: who is included", () => {
  const read = (over: Partial<BriefingRead> = {}): BriefingRead => ({ brief: { coverage: [] } as unknown as BriefingRead["brief"], saved: saved(["x."], []), mail: { access: true, attention: [], more: 0, fresh: [], stillWaiting: [], money: [], mailboxOf: {} }, calendar: { access: false }, mailShown: true, calendarShown: true, isAdmin: true, ...over });
  const ok = (c: typeof AA, r: BriefingRead): LaneResult<BriefingRead> => ({ ...c, state: "ok", value: r });
  it("a company without the mail view, hiding Mail or refused is absent and unnamed; a mail failure is included", () => {
    const rs: LaneResult<BriefingRead>[] = [
      ok(AA, read()),
      ok(BB, read({ mail: { access: false }, saved: saved(["Beta secret."], ["b"]) })), // lacks the mail view
      { ...CC, state: "no_access" },
      { laneId: "DD", laneName: "Delta Co", state: "hidden" },
      { laneId: "EE", laneName: "Echo Co", state: "unavailable", shown: { mail: true, calendar: false } },
    ];
    const lanes = summaryLanesOf(rs);
    expect(lanes.map((l) => `${l.laneId}:${l.state}`)).toEqual(["AA:ok", "EE:failed_read"]);
    const m = mergeSummaries(lanes, NOW, TZ);
    expect(JSON.stringify(m)).not.toMatch(/Beta|BB|Gamma|Delta/);
  });
  it("a mail part outage is that company's 'could not be loaded'; a whole-read failure of a company that does not show mail is absent; a company that hides Mail is absent", () => {
    const rs: LaneResult<BriefingRead>[] = [
      ok(AA, read({ mail: { access: false, unavailable: true } })), // the person holds the view and the mail part failed
      { ...BB, state: "unavailable", shown: { mail: false, calendar: true } }, // the whole read failed and the company shows no mail
      ok(CC, read({ mailShown: false })), // the company hides Mail
    ];
    const lanes = summaryLanesOf(rs);
    expect(lanes.map((l) => `${l.laneId}:${l.state}`)).toEqual(["AA:failed_read"]);
    const m = mergeSummaries(lanes, NOW, TZ);
    expect(m.without).toEqual([{ company: AA, kind: "unreadable" }]);
    expect(JSON.stringify(m)).not.toMatch(/Beta|BB|Gamma|CC/);
  });
});

describe("property: no output item holds text of two companies", () => {
  it("every priority, line and status carries one company's text", () => {
    const words = ["alpha", "beta", "gamma", "delta", "sigma", "kappa"];
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    for (let run = 0; run < 200; run++) {
      const cos = [AA, BB, CC].slice(0, 1 + rnd(3));
      const src = new Map<string, string[]>();
      const lanes = cos.map((c) => {
        const texts = Array.from({ length: rnd(5) }, () => `${c.laneId}-${words[rnd(words.length)]}-${String(rnd(3))}`);
        const lines = Array.from({ length: rnd(5) }, (_, i) => `${c.laneId} line ${String(i)} ${words[rnd(words.length)]}.`);
        src.set(c.laneId, [...texts, ...lines]);
        return lane(c, saved(lines, texts));
      });
      const m = mergeSummaries(lanes, NOW, TZ);
      const owners = (t: string) => [...src].filter(([, v]) => v.some((x) => t.includes(x) || x.includes(t))).map(([k]) => k);
      for (const p of m.priorities) expect(owners(p.text), p.text).toContain(p.companies[0]?.laneId);
      for (const p of m.parts) for (const l of [...p.lines, ...p.more]) expect(owners(l.text), l.text).toEqual([p.company.laneId]);
      const ids = new Set(cos.map((c) => c.laneId));
      for (const p of m.priorities) for (const other of ["AA", "BB", "CC"]) if (!ids.has(other)) expect(p.text).not.toContain(other);
      for (const p of m.priorities) expect(p.text.match(/\b(AA|BB|CC)-/g)?.length ?? 1).toBe(1); // never two companies' text in one string
    }
  });
});
