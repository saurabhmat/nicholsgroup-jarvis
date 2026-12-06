// T-372: the address of group Messages (`/group/messages?company=<CODE>&account=<connection id>`). PURE: no read, no clock. A value of the address counts only after it was looked up in what the reads
// returned (a company whose read answered with chats; an account that is the `conn` of a returned row, of the chosen company when one is chosen). Anything else is dropped and never written into a link.
import { COMPANY_KEY } from "./group-merge";

export const ACCOUNT_KEY = "account";

/** What the reads returned, per company: its code and the connection ids of its chat rows. */
export type MessagesOffer = { laneId: string; conns: readonly string[] };
export type MessagesChoice = { company: string | null; account: string | null };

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

/** The address of one state; only accepted values go in (a member's code and a connection id of a returned row). */
export function messagesAddress(base: string, a: Partial<MessagesChoice>): string {
  const q = new URLSearchParams();
  if (a.company) q.set(COMPANY_KEY, a.company);
  if (a.account) q.set(ACCOUNT_KEY, a.account);
  const text = q.toString();
  return text === "" ? base : `${base}?${text}`;
}
