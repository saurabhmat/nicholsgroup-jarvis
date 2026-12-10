// T-372: the address of group Messages (`/group/messages?company=<CODE>&account=<connection id>`). PURE: no read, no clock. A value of the address counts only after it was looked up in what the reads
// returned (a company whose read answered with chats; an account that is the `conn` of a returned row, of the chosen company when one is chosen). Anything else is dropped and never written into a link.
import { COMPANY_KEY } from "./group-merge";

export const ACCOUNT_KEY = "account";
export const CONN_KEY = "conn";
export const CHAT_KEY = "chat";

/** What the reads returned, per company: its code and the connection ids of its chat rows. */
export type MessagesOffer = { laneId: string; conns: readonly string[] };
export type MessagesChoice = { company: string | null; account: string | null };
/** T-375: one chat row the reads returned: its company's code, its account's connection id and its chat key. */
export type OfferedChat = { laneId: string; conn: string; key: string };
/** T-375: the open chat. The company is the ROW's own (a group member); `conn` and `chat` are the row's own values. */
export type OpenChat = { laneId: string; conn: string; chat: string };

const one = (v: string | string[] | undefined): string | null => (typeof v === "string" && v !== "" ? v : null);

/** The choice that HOLDS: `company` is one of the offered companies (exact code); `account` is a connection of an offered row (and of the chosen company when one is chosen). Else null. */
export function messagesChoice(offers: readonly MessagesOffer[], query: Record<string, string | string[] | undefined>): MessagesChoice {
  const asked = one(query[COMPANY_KEY]);
  const company = asked === null ? null : (offers.find((o) => o.laneId === asked)?.laneId ?? null);
  const accountAsked = one(query[ACCOUNT_KEY]);
  const pool = offers.filter((o) => company === null || o.laneId === company);
  const account = accountAsked === null ? null : (pool.flatMap((o) => o.conns).find((c) => c === accountAsked) ?? null);
  return { company, account };
}

/**
 * T-375: the open chat of the address (`?conn=<connection id>&chat=<chat key>`). It counts only when BOTH values equal, exactly, the connection and the key of ONE row the reads returned for this person; the company is that row's own
 * (a group member), never read from the address. A `chat` without `conn`, an unknown, another person's or a non-member's `conn`, a key of no row, an array or an empty value: null (nothing opens, nothing is read, nothing is in a link).
 */
export function openChatOf(rows: readonly OfferedChat[], query: Record<string, string | string[] | undefined>): OpenChat | null {
  const conn = one(query[CONN_KEY]);
  const chat = one(query[CHAT_KEY]);
  if (conn === null || chat === null) return null;
  const row = rows.find((r) => r.conn === conn && r.key === chat);
  return row ? { laneId: row.laneId, conn: row.conn, chat: row.key } : null;
}

/** The address of one state; only accepted values go in (a member's code, a connection id of a returned row and, for an open chat, that row's key). */
export function messagesAddress(base: string, a: Partial<MessagesChoice> & { conn?: string | null; chat?: string | null }): string {
  const q = new URLSearchParams();
  if (a.company) q.set(COMPANY_KEY, a.company);
  if (a.account) q.set(ACCOUNT_KEY, a.account);
  if (a.conn && a.chat) {
    q.set(CONN_KEY, a.conn);
    q.set(CHAT_KEY, a.chat);
  }
  const text = q.toString();
  return text === "" ? base : `${base}?${text}`;
}

// ---------------------------------------------------------------- T-401: the one Messages page (`/group/messages`)
// The page lists mail, Teams chats and Signal conversations in one list. Its address: `source` (email | teams | signal), `company` (a member's code), and the open item: a Teams chat by `conn` + `chat` (above), a Signal conversation by
// `signal` (its id) + `signal_company` (the member's code of the row). A mail opens at the path `/group/messages/<CODE>/<id>` (not here). Every value is LOOKED UP in what the reads returned before it is used or written into a link.
export const SOURCE_KEY = "source";
export const SIGNAL_KEY = "signal";
export const SIGNAL_COMPANY_KEY = "signal_company";
export const SOURCES = ["email", "teams", "signal"] as const;
export type MessageSource = (typeof SOURCES)[number];
/** One Signal row the reads returned: its company's code and its conversation id. */
export type OfferedSignal = { laneId: string; id: string };
export type OpenSignal = OfferedSignal;

/** Whether the address asks for a Teams chat or a Signal conversation at all (SHAPE only, so the pane can say "nothing" without any read). */
export function itemAsked(query: Record<string, string | string[] | undefined>): boolean {
  return (one(query[CONN_KEY]) !== null && one(query[CHAT_KEY]) !== null) || one(query[SIGNAL_KEY]) !== null;
}

/** The source filter that HOLDS: one of the sources that have rows. Else null (all). */
export function sourceChoice(offered: readonly MessageSource[], query: Record<string, string | string[] | undefined>): MessageSource | null {
  const asked = one(query[SOURCE_KEY]);
  return asked === null ? null : (offered.find((s) => s === asked) ?? null);
}

/** The company filter that HOLDS: the exact code of a company that has rows. Else null (all). */
export function companyChoice(codes: readonly string[], query: Record<string, string | string[] | undefined>): string | null {
  const asked = one(query[COMPANY_KEY]);
  return asked === null ? null : (codes.find((c) => c === asked) ?? null);
}

/** The open Signal conversation: counts only when BOTH values equal, exactly, the company and the id of ONE Signal row the reads returned. The company is that row's own. */
export function openSignalOf(rows: readonly OfferedSignal[], query: Record<string, string | string[] | undefined>): OpenSignal | null {
  const id = one(query[SIGNAL_KEY]);
  const company = one(query[SIGNAL_COMPANY_KEY]);
  if (id === null || company === null) return null;
  const row = rows.find((r) => r.laneId === company && r.id === id);
  return row ? { laneId: row.laneId, id: row.id } : null;
}

/** The address of one state of the page; only accepted values go in. */
export function messagesAllAddress(base: string, a: { source?: MessageSource | null; company?: string | null; conn?: string | null; chat?: string | null; signal?: OpenSignal | null; pages?: number | null }): string {
  const q = new URLSearchParams();
  if (a.source) q.set(SOURCE_KEY, a.source);
  if (a.company) q.set(COMPANY_KEY, a.company);
  if (a.conn && a.chat) {
    q.set(CONN_KEY, a.conn);
    q.set(CHAT_KEY, a.chat);
  }
  if (a.signal) {
    q.set(SIGNAL_KEY, a.signal.id);
    q.set(SIGNAL_COMPANY_KEY, a.signal.laneId);
    if (a.pages && a.pages > 1) q.set("pages", String(a.pages));
  }
  const text = q.toString();
  return text === "" ? base : `${base}?${text}`;
}
