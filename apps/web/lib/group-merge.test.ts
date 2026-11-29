// T-308 (spec 9.4, 13.2, 16 tests 7, 8): the merge of the companies' attention lists. Pure: the inputs are already-read results. Synthetic data only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { laneConfigSchema } from "@nichols/core/lane-config";
import { attentionBand, rankAttention, type AttentionRules, type AttentionThread, type ThreadRow } from "@nichols/briefing/domain";
import type { MailSection } from "./briefing";
import { chipLabel, mergeAttention, type AttentionLane } from "./group-merge";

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
    expect(imports).toEqual(["@nichols/briefing/domain", "./briefing"]);
    expect(src).not.toMatch(/\.(rpc|from|schema)\s*\(/);
  });
});
