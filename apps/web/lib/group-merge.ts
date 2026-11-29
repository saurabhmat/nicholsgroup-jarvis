// Group Home merges (T-308 to T-310, docs/specs/group-view.md 9.4, 9.5). PURE functions: they receive results that were already read, company by company, and do no I/O, read
// no clock (the instant is passed in), and call no database. Every output row carries its company ({ laneId, laneName }); nothing here adds a number across companies
// (spec P-7, rule 7): counts stay per company. The order of the input list is the group order (by code) and is the tie-break everywhere below.
import { attentionBand, type AttentionThread, type SourceTag } from "@nichols/briefing/domain";
import type { MailSection } from "./briefing";

/** The company a row belongs to: its code and its display name from the lane record (never from row content). */
export type Company = { laneId: string; laneName: string };

/** The name drawn on a company chip: the lane's name; with the code in parentheses only when another company in the group has the same name (spec 15 item 1). */
export function chipLabel(company: Company, all: readonly Company[]): string {
  return all.some((o) => o.laneId !== company.laneId && o.laneName === company.laneName) ? `${company.laneName} (${company.laneId})` : company.laneName;
}

// ---------------------------------------------------------------------------------------------------------------- Needs your attention

/** One company's mail after its own saved summary was applied, plus its own freshness window (hours). */
export type AttentionLane = Company & { mail: MailSection; freshHours: number };

export type AttentionRowData = Company & {
  /** The company's own ranked item (its key is unique only inside the company). */
  item: AttentionThread;
  /** The mailbox address of the row's connection (shown as "to ..." only when the company reads several mailboxes). */
  mailbox: string | undefined;
  source: SourceTag | undefined;
  showMailbox: boolean;
  /** The company labels its sources by provider (a non-Google mailbox is connected). */
  labelled: boolean;
};

export type AttentionMerged = {
  /** At most `limit` rows, in merged order. */
  rows: AttentionRowData[];
  /** Per company with fresh items that are not shown: how many. */
  moreIn: (Company & { count: number })[];
  /** Per company with "still waiting" (older) items: how many. */
  waitingIn: (Company & { count: number })[];
  /** The companies whose mail was readable (the "across n companies" note). */
  contributing: Company[];
  /** The freshness window when every contributing company has the same one, else null ("each company's attention window"). */
  commonFreshHours: number | null;
};

const receivedMs = (a: AttentionThread): number => {
  const ms = Date.parse(a.thread.receivedAt);
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * Merges the companies' attention lists: band (the SAME bands `rankAttention` uses: `attentionBand`), then the latest inbound message newest first, then the company's place in the
 * group, then the company's own rank, then the key (so the order is total and stable). Shows the first `limit` (company Home's own cap, 5). Companies whose mail is not readable
 * contribute nothing. Rows of one company that is shown more than the cap allows are counted in `moreIn`, per company.
 */
export function mergeAttention(lanes: readonly AttentionLane[], limit = 5): AttentionMerged {
  type Candidate = { lane: AttentionLane; place: number; rank: number; item: AttentionThread; band: number };
  const candidates: Candidate[] = [];
  const contributing: AttentionLane[] = [];
  const waiting: (Company & { count: number })[] = [];
  lanes.forEach((lane, place) => {
    const mail = lane.mail;
    if (!mail.access) return;
    contributing.push(lane);
    (mail.fresh ?? mail.attention).forEach((item, rank) => candidates.push({ lane, place, rank, item, band: attentionBand(item) }));
    if (mail.stillWaiting.length > 0) waiting.push({ laneId: lane.laneId, laneName: lane.laneName, count: mail.stillWaiting.length });
  });
  candidates.sort((a, b) => a.band - b.band || receivedMs(b.item) - receivedMs(a.item) || a.place - b.place || a.rank - b.rank || a.item.key.localeCompare(b.item.key));
  const shown = candidates.slice(0, Math.max(0, limit));
  const rows = shown.map(({ lane, item }): AttentionRowData => {
    const mail = lane.mail;
    const connectionId = item.thread.connectionId;
    const mailboxOf = mail.access ? mail.mailboxOf : {};
    return {
      laneId: lane.laneId,
      laneName: lane.laneName,
      item,
      mailbox: mailboxOf[connectionId],
      source: mail.access ? mail.sourceOf?.[connectionId] : undefined,
      showMailbox: new Set(Object.values(mailboxOf)).size > 1,
      labelled: mail.access && mail.sourceOf !== undefined,
    };
  });
  const moreIn = lanes.flatMap((lane) => {
    const total = lane.mail.access ? (lane.mail.fresh ?? lane.mail.attention).length : 0;
    const count = total - shown.filter((s) => s.lane.laneId === lane.laneId).length;
    return count > 0 ? [{ laneId: lane.laneId, laneName: lane.laneName, count }] : [];
  });
  const hours = new Set(contributing.map((l) => l.freshHours));
  return {
    rows,
    moreIn,
    waitingIn: waiting,
    contributing: contributing.map(({ laneId, laneName }) => ({ laneId, laneName })),
    commonFreshHours: hours.size === 1 ? ([...hours][0] ?? null) : null,
  };
}
