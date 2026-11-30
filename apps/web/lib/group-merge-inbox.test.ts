// T-313: the pure Inbox merge (`mergeInbox`): order, ties, the cap, and where each company's cursor goes next. Synthetic rows only.
import { describe, expect, it } from "vitest";
import { mergeInbox, type InboxLane } from "./group-merge";
import type { InboxRow } from "./inbox";

const r = (id: string, at: string): InboxRow => ({ messageId: id, fromName: null, fromAddress: null, subject: null, receivedAt: at, isRead: true, isImportant: false, isStarred: false, hasAttachments: false });
const t = (m: number) => new Date(Date.UTC(2026, 10, 12, 0, m)).toISOString();
const lane = (laneId: string, rows: InboxRow[], over: Partial<InboxLane> = {}): InboxLane => ({ laneId, laneName: `${laneId} Co`, rows, since: null, next: null, ...over });

describe("mergeInbox", () => {
  it("newest first; equal times by company place, then the company's own order; a company's own rows are never re-ordered", () => {
    const m = mergeInbox([lane("AA", [r("a9", t(5)), r("a1", t(5)), r("a0", t(1))]), lane("BB", [r("b5", t(5)), r("b0", t(9))])], 50);
    expect(m.rows.map((x) => x.row.messageId)).toEqual(["b0", "a9", "a1", "b5", "a0"]);
    expect(m.rows.map((x) => x.company.laneId)).toEqual(["BB", "AA", "AA", "BB", "AA"]);
  });

  it("the cap shows the newest `limit`; each company's cursor stops at ITS last shown row, and a company with none shown keeps where it was", () => {
    const aa = lane("AA", [r("a3", t(9)), r("a2", t(8)), r("a1", t(7))], { next: { before: t(7), id: "a1" } });
    const bb = lane("BB", [r("b3", t(3)), r("b2", t(2))], { since: { before: t(4), id: "x" }, next: { before: t(2), id: "b2" } });
    const m = mergeInbox([aa, bb], 2);
    expect(m.rows.map((x) => x.row.messageId)).toEqual(["a3", "a2"]);
    expect(m.next).toEqual([{ laneId: "AA", cursor: { before: t(8), id: "a2" } }, { laneId: "BB", cursor: { before: t(4), id: "x" } }]);
    expect(m.more).toBe(true);
  });

  it("a company shown in full moves to its OWN next cursor, or to the end when it has none; when every company has ended there is no more", () => {
    const m = mergeInbox([lane("AA", [r("a1", t(2))], { next: { before: t(2), id: "a1" } }), lane("BB", [r("b1", t(1))])], 50);
    expect(m.next).toEqual([{ laneId: "AA", cursor: { before: t(2), id: "a1" } }, { laneId: "BB", cursor: "end" }]);
    expect(m.more).toBe(true);
    expect(mergeInbox([lane("AA", [r("a1", t(2))]), lane("BB", [])], 50).more).toBe(false);
  });

  it("a company that ended stays ended; a company whose read failed keeps its cursor and, when it was already being paged, still counts as more (H1: the list never ends silently); a failed first page does not", () => {
    const m = mergeInbox([lane("AA", [], { ended: true }), lane("BB", [], { failed: true, since: { before: t(3), id: "b" } })], 50);
    expect(m.next).toEqual([{ laneId: "AA", cursor: "end" }, { laneId: "BB", cursor: { before: t(3), id: "b" } }]);
    expect(m.more).toBe(true);
    expect(mergeInbox([lane("AA", [], { ended: true }), lane("BB", [], { failed: true, since: null })], 50).more).toBe(false);
  });

  it("is pure: the input lists are not changed", () => {
    const rows = [r("a1", t(2)), r("a2", t(1))];
    const input = [lane("AA", rows)];
    mergeInbox(input, 1);
    expect(rows.map((x) => x.messageId)).toEqual(["a1", "a2"]);
    expect(input[0]?.rows).toBe(rows);
  });
});
