// T-367: Claire reads mail. Three read tools for the chat, under the `email` policy category and the `own_mail` view:
//   search_mail          find mail in the person's OWN mailboxes of this company (metadata only)
//   read_mail            the text of ONE mail, live (never stored, cached, logged, audited or put in an address: rule 6)
//   list_attention_mail  Home's "Needs your attention" for this person, by Home's own function (loadBriefing / rankAttention)
// Everything that comes from a mail (sender, subject, text, a rule's reason line) is untrusted data (rule 9): not in `trustedFields`, so the loop wraps it.
// Nothing is written anywhere (effect `read`, rule 5). Readers are injected (facade search and readBody, the mailbox list, Home's loader) so the tests use fakes.
// Two locks stand before every provider call, and both are required: (a) the mailbox is one of the CALLER's own in THIS company, read with the caller's own lane client
// under RLS (Coverage); (b) the facade's owner argument (`ctx.userId`), which the facade checks against the connection row. A miss on (a) answers a fixed "not found".
import { z } from "zod";
import { nyMidnight, type ToolDescriptor, type ToolRegistry } from "@nichols/ai/tools";
import { gmailThreadUrl } from "@nichols/connectors/comms";
import type { MessageMeta } from "@nichols/connectors/comms";
import { briefingFor, latestBriefing, withSummaryApplied, type BriefingView, type SavedBriefingView } from "./briefing";
import { displayText } from "./display-text";
import { HOME_TZ } from "./home-tz";
import { isMessageId, mailboxesOfClient, type MailboxTag } from "./inbox";
import { withTimeout } from "./with-timeout";

export const MAX_MAILBOXES = 4;
export const SEARCH_LIMIT_MS = 10_000;
export const READ_LIMIT_MS = 15_000;
export const READ_TEXT_CHARS = 6_000;
export const MAX_READS_PER_QUESTION = 5;
/** Per question (per request): at most this many searches, and this many looks at the attention list. A refused call counts and makes no provider call. */
export const MAX_SEARCHES_PER_QUESTION = 3;
export const MAX_ATTENTION_LISTS_PER_QUESTION = 2;
/** What one mailbox is asked for when sender or dates are filtered here (was 50). */
export const FILTERED_ASK = 25;
/** Fixed words: the same for "not yours", "another company", "unknown" and "refused by the owner check". */
export const NOT_FOUND = "not found";
export const LIMIT_REACHED = "limit reached for this question";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_CTRL = /^[^\u0000-\u001F\u007F-\u009F]*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// The same rule as the source schema's in-app path (packages/ai tools/registry.ts): a link that would not pass is left out, never sent.
const IN_APP = /^\/[A-Za-z0-9_][A-Za-z0-9_/-]{0,300}$/;
export const DATE_TIME = new Intl.DateTimeFormat("en-US", { timeZone: HOME_TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const TIMED_OUT = Symbol("timed out");

const validDay = (v: string): boolean => DAY.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().startsWith(v);

type Db = Parameters<typeof mailboxesOfClient>[0];

/** The facade's two reads with the owner argument REQUIRED (the facade's own parameter is optional; here a call without the person cannot be written). */
export type ClaireMailReaders = {
  search(laneId: string, connectionId: string, query: { query: string; limit: number; match?: "phrase" | "all_words" }, ownerUserId: string): Promise<{ data: MessageMeta[] }>;
  readBody(laneId: string, connectionId: string, messageId: string, ownerUserId: string): Promise<{ text: string; truncated: boolean }>;
};

export type ClaireToolDeps = {
  readers: ClaireMailReaders;
  now?: () => Date;
  /** The person's own mailboxes in this company (default: Coverage under the lane client). */
  mailboxes?: (client: Db, laneId: string) => Promise<MailboxTag[] | undefined>;
  /** Home's loader (default: briefingFor, the function Home calls). */
  briefing?: (client: Db, laneId: string, now: Date, tz: string) => Promise<BriefingView>;
  /** The person's latest saved daily summary (default: latestBriefing, what Home reads); Home takes the rows it marked "no reply needed" off, and so does the attention list. */
  saved?: (client: Db, laneId: string) => Promise<SavedBriefingView | null>;
  /** Tool name and an outcome word only. Never a value. */
  log?: (tool: string, outcome: string) => void;
  searchLimitMs?: number;
  readLimitMs?: number;
};

const defaultLog = (tool: string, outcome: string) => console.info("[claire]", tool, outcome);

export const clip = (v: string | null | undefined, n: number): string | null => {
  const t = typeof v === "string" ? displayText(v).trim() : "";
  return t === "" ? null : [...t].slice(0, n).join("");
};

/** The provider query the tool builds from the model's words: one plain phrase. Quotes, backslashes, control and invisible characters go; spaces collapse; 200 characters. The connectors then quote it for their provider. */
export function plainQuery(words: string): string {
  const plain = words
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF"'`\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...plain].slice(0, 200).join("").trim();
}

type Ref = { connectionId: string; provider: "google" | "microsoft"; row: Record<string, unknown> };

/** core.inbox_message_ref under the person's own lane client: the row when the mail is in the portal's list for them, else null. Any failure is null (no link, no proof). */
async function proveInList(client: Db, laneId: string, messageId: string): Promise<Ref | null> {
  try {
    const { data, error } = await client.schema("core").rpc("inbox_message_ref", { p_lane: laneId, p_message_id: messageId });
    if (error) return null;
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
    if (!row || typeof row.connection_id !== "string" || (row.provider !== "google" && row.provider !== "microsoft")) return null;
    return { connectionId: row.connection_id, provider: row.provider, row };
  } catch {
    return null;
  }
}

const inAppLink = (laneId: string, id: string): string | undefined => {
  const p = `/${laneId}/inbox/${id}`;
  return IN_APP.test(p) ? p : undefined;
};

const sourceEnvelope = (now: Date) => ({ asOf: now.toISOString() });

export type ClaireCounters = { reads: number; searches: number; attention: number };
export const newCounters = (): ClaireCounters => ({ reads: 0, searches: 0, attention: 0 });

export function searchMailTool(deps: ClaireToolDeps, counter: ClaireCounters = newCounters()) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  return {
    name: "search_mail",
    description:
      "Search this person's own mail in this company by 2 to 4 key words (not a sentence; every word must appear), optionally by sender and dates (YYYY-MM-DD, New York days). Returns metadata only (sender, subject, time, mailbox, id); " +
      "use read_mail with an id and mailbox from here to read one mail's text. Search before saying a mail does not exist. At most 3 searches per question.",
    category: "email",
    effect: "read",
    requiredView: "own_mail",
    args: z.strictObject({
      words: z.string().min(1).max(200).regex(NO_CTRL).regex(/\S/),
      from: z.string().min(1).max(100).regex(NO_CTRL).optional(),
      after: z.string().regex(DAY).refine(validDay).optional(),
      before: z.string().regex(DAY).refine(validDay).optional(),
      limit: z.number().int().min(1).max(15).default(10),
    }),
    resultStore: "refs_only",
    // `id` is a provider-made id checked against the message-id pattern (read_mail needs it back exactly); `mailbox` is a uuid. Everything else from a mail is wrapped.
    trustedFields: ["count", "messages[].id", "messages[].mailbox", "messages[].received_at", "messages[].received_display", "messages[].unread", "status", "message"],
    async run(ctx, args) {
      const t = now();
      const notes: string[] = [];
      const empty = (status: string) => ({ data: { status, count: 0, messages: [] as never[] }, sources: [], ...sourceEnvelope(t), freshness: "live" as const, notes });
      // At most three per question, counted before anything else (every call, including the refused ones): the fourth makes no provider call.
      counter.searches += 1;
      if (counter.searches > MAX_SEARCHES_PER_QUESTION) {
        log("search_mail", "limit_reached");
        return { ...empty("limit_reached"), data: { status: "limit_reached", message: LIMIT_REACHED, count: 0, messages: [] as never[] } };
      }
      // With a sender, the sender's words go to the provider too (it matches the name or address in the header); the tool's own `from` filter still applies to the answers.
      const fromWords = args.from !== undefined ? plainQuery(args.from) : "";
      const query = plainQuery(fromWords === "" ? args.words : `${args.words} ${fromWords}`);
      if (plainQuery(args.words) === "") return empty("no_words");
      const all = await (deps.mailboxes ?? mailboxesOfClient)(ctx.client, ctx.laneId);
      const owned = (all ?? []).filter((m) => UUID.test(m.connectionId));
      if (owned.length === 0) {
        notes.push("No mailbox of yours is connected in this company.");
        log("search_mail", "no_mailbox");
        return empty("no_mailbox");
      }
      const boxes = owned.slice(0, MAX_MAILBOXES);
      if (owned.length > MAX_MAILBOXES) notes.push(`Only ${String(MAX_MAILBOXES)} of your ${String(owned.length)} mailboxes were searched.`);
      const filtered = args.from !== undefined || args.after !== undefined || args.before !== undefined;
      // The connectors take plain text only (they quote it themselves; neither accepts operators), so sender and dates are applied here, to the answers: ask for more when a filter is set.
      const ask = filtered ? FILTERED_ASK : args.limit;
      const answers = await Promise.all(
        boxes.map(async (box) => {
          try {
            const r = await withTimeout(deps.readers.search(ctx.laneId, box.connectionId, { query, limit: ask, match: "all_words" }, ctx.userId), deps.searchLimitMs ?? SEARCH_LIMIT_MS, TIMED_OUT);
            return r === TIMED_OUT ? null : r.data.map((meta) => ({ meta, box }));
          } catch {
            return null;
          }
        }),
      );
      const failed = answers.filter((a) => a === null).length;
      if (failed > 0) notes.push(failed === 1 ? "One mailbox could not be searched." : `${String(failed)} mailboxes could not be searched.`);
      const lo = args.after ? nyMidnight(new Date(`${args.after}T12:00:00Z`)).getTime() : -Infinity;
      const hi = args.before ? nyMidnight(new Date(`${args.before}T12:00:00Z`), 1).getTime() : Infinity;
      const needle = args.from?.normalize("NFKC").toLowerCase().trim();
      const seen = new Set<string>();
      const hits = answers
        .flatMap((a) => a ?? [])
        .filter(({ meta }) => {
          const at = Date.parse(meta.received_at);
          if (Number.isNaN(at) || at < lo || at >= hi) return false;
          if (needle && !`${meta.from_name ?? ""} ${meta.from_address ?? ""}`.toLowerCase().includes(needle)) return false;
          if (!isMessageId(meta.message_id) || meta.message_id.length > 200) return false;
          const key = `${meta.message_id}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) => Date.parse(b.meta.received_at) - Date.parse(a.meta.received_at))
        .slice(0, args.limit);
      // Proof of "in the portal's list" for every result, side by side, with the person's own lane client.
      const proofs = await Promise.all(hits.map(({ meta }) => proveInList(ctx.client, ctx.laneId, meta.message_id)));
      const messages = hits.map(({ meta, box }, i) => {
        const proof = proofs[i];
        const inList = proof !== null && proof !== undefined && proof.connectionId === box.connectionId;
        const url = inList
          ? inAppLink(ctx.laneId, meta.message_id)
          : box.provider === "google"
            ? (gmailThreadUrl(box.account, meta.thread_id) ?? undefined)
            : (meta.source_url ?? undefined);
        const from = clip(meta.from_name, 150) ?? clip(meta.from_address, 150) ?? "(unknown sender)";
        const received = new Date(Date.parse(meta.received_at));
        return {
          id: meta.message_id,
          mailbox: box.connectionId,
          mailbox_account: box.account,
          from,
          from_address: clip(meta.from_address, 200),
          subject: clip(meta.subject, 300) ?? "(no subject)",
          received_at: received.toISOString(),
          received_display: DATE_TIME.format(received),
          unread: meta.is_read !== true,
          url,
        };
      });
      log("search_mail", failed > 0 ? "partial" : "ok");
      return {
        data: {
          status: "ok",
          count: messages.length,
          messages: messages.map((m) => ({ id: m.id, mailbox: m.mailbox, mailbox_account: m.mailbox_account, from: m.from, from_address: m.from_address, subject: m.subject, received_at: m.received_at, received_display: m.received_display, unread: m.unread })),
        },
        sources: messages.map((m) => ({
          kind: "email",
          id: m.id,
          label: m.subject,
          detail: `${m.from} · ${m.received_display}`.slice(0, 200),
          ...(m.unread ? { unread: true } : {}),
          ...(m.url !== undefined ? { url: m.url } : {}),
        })),
        ...sourceEnvelope(t),
        freshness: "live" as const,
        notes,
      };
    },
  } satisfies ToolDescriptor<{ words: string; from?: string; after?: string; before?: string; limit: number }>;
}

export function readMailTool(deps: ClaireToolDeps, counter: { reads: number }) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  return {
    name: "read_mail",
    description:
      "Read the text of ONE mail of this person (live, at most 6,000 characters), by the id and mailbox that search_mail or list_attention_mail returned. " +
      "Use only when the question needs more than the sender, subject and time. At most 5 per question.",
    category: "email",
    effect: "read",
    requiredView: "own_mail",
    args: z.strictObject({
      id: z.string().regex(/^[A-Za-z0-9_=@.+:-]{1,512}$/),
      mailbox: z.string().regex(UUID),
    }),
    resultStore: "refs_only",
    trustedFields: ["status", "message", "truncated", "received_at", "received_display"],
    async run(ctx, args) {
      const t = now();
      const answer = (status: string, message: string) => ({ data: { status, message }, sources: [], ...sourceEnvelope(t), freshness: "live" as const, notes: [] as string[] });
      // At most five per question, counted before anything else (every call, including the refused ones): the sixth makes no provider call.
      counter.reads += 1;
      if (counter.reads > MAX_READS_PER_QUESTION) {
        log("read_mail", "limit_reached");
        return answer("limit_reached", LIMIT_REACHED);
      }
      if (!isMessageId(args.id)) return answer("not_found", NOT_FOUND);
      // Lock (a): the mailbox is one of THIS person's own in THIS company, under RLS.
      const own = await (deps.mailboxes ?? mailboxesOfClient)(ctx.client, ctx.laneId);
      if (!(own ?? []).some((m) => m.connectionId.toLowerCase() === args.mailbox.toLowerCase())) {
        log("read_mail", "not_found");
        return answer("not_found", NOT_FOUND);
      }
      // A mail in the portal's list must belong to that same mailbox.
      const proof = await proveInList(ctx.client, ctx.laneId, args.id);
      if (proof !== null && proof.connectionId.toLowerCase() !== args.mailbox.toLowerCase()) {
        log("read_mail", "not_found");
        return answer("not_found", NOT_FOUND);
      }
      // Lock (b): the facade checks the owner argument against the connection row before any token is read.
      let body: { text: string; truncated: boolean } | typeof TIMED_OUT;
      try {
        body = await withTimeout(deps.readers.readBody(ctx.laneId, args.mailbox, args.id, ctx.userId), deps.readLimitMs ?? READ_LIMIT_MS, TIMED_OUT);
      } catch (e) {
        // The kind only, never the message.
        const kind = typeof e === "object" && e !== null && "info" in e ? (e as { info?: { kind?: unknown } }).info?.kind : undefined;
        if (kind === "forbidden" || kind === "not_found") {
          log("read_mail", "not_found");
          return answer("not_found", NOT_FOUND);
        }
        log("read_mail", "error");
        return answer("unavailable", "The mail could not be read.");
      }
      if (body === TIMED_OUT) {
        log("read_mail", "timeout");
        return answer("timeout", "The mail could not be read in time.");
      }
      const clean = displayText(body.text);
      const chars = [...clean];
      const cut = chars.length > READ_TEXT_CHARS;
      const text = cut ? chars.slice(0, READ_TEXT_CHARS).join("") : clean;
      const row = proof?.row;
      const received = row && typeof row.received_at === "string" && !Number.isNaN(Date.parse(row.received_at)) ? new Date(Date.parse(row.received_at)) : null;
      const from = row ? (clip(typeof row.from_name === "string" ? row.from_name : null, 150) ?? clip(typeof row.from_address === "string" ? row.from_address : null, 150)) : null;
      const subject = row ? clip(typeof row.subject === "string" ? row.subject : null, 300) : null;
      const notes: string[] = [];
      if (!row) notes.push("This mail is not in the portal's list, so its sender, subject and time are not available.");
      log("read_mail", "ok");
      const url = proof ? inAppLink(ctx.laneId, args.id) : undefined;
      return {
        data: {
          status: "ok",
          from,
          subject,
          received_at: received?.toISOString() ?? null,
          received_display: received ? DATE_TIME.format(received) : null,
          text,
          truncated: body.truncated || cut,
        },
        sources: [
          {
            kind: "email",
            id: args.id.slice(0, 200),
            label: subject ?? "Mail",
            ...(from || received ? { detail: `${from ?? "(unknown sender)"}${received ? ` · ${DATE_TIME.format(received)}` : ""}`.slice(0, 200) } : {}),
            ...(url !== undefined ? { url } : {}),
          },
        ],
        ...sourceEnvelope(t),
        freshness: "live" as const,
        notes,
      };
    },
  } satisfies ToolDescriptor<{ id: string; mailbox: string }>;
}

export function attentionMailTool(deps: ClaireToolDeps, counter: ClaireCounters = newCounters()) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  return {
    name: "list_attention_mail",
    description:
      "The mail that needs this person's attention, by the same rules as Home's \"Needs your attention\" (the top rows, and what is still waiting), each with the rule's reason. " +
      "Use for \"what is important\", \"what needs me\". For \"what came in\" use list_recent_mail. At most 2 per question.",
    category: "email",
    effect: "read",
    requiredView: "own_mail",
    args: z.strictObject({}),
    resultStore: "refs_only",
    trustedFields: ["status", "message", "more", "top[].id", "top[].mailbox", "top[].kind", "top[].received_at", "top[].received_display", "still_waiting[].id", "still_waiting[].mailbox", "still_waiting[].kind", "still_waiting[].received_at", "still_waiting[].received_display"],
    async run(ctx) {
      const t = now();
      counter.attention += 1;
      if (counter.attention > MAX_ATTENTION_LISTS_PER_QUESTION) {
        log("list_attention_mail", "limit_reached");
        return { data: { status: "limit_reached", message: LIMIT_REACHED, top: [], still_waiting: [], more: 0 }, sources: [], ...sourceEnvelope(t), freshness: "live" as const, notes: [] };
      }
      // The same function Home calls, with the person's own lane client: the lane's rules come from lane_config there, none is re-implemented here.
      const view = await (deps.briefing ?? briefingFor)(ctx.client, ctx.laneId, t, HOME_TZ);
      const env = { ...sourceEnvelope(t), freshness: "live" as const };
      if (!view.mail.access) {
        log("list_attention_mail", view.mail.unavailable ? "unavailable" : "no_access");
        return { data: { status: view.mail.unavailable ? "unavailable" : "no_access", top: [], still_waiting: [], more: 0 }, sources: [], ...env, notes: [] };
      }
      // Home takes off the rows the saved daily summary marked "no reply needed" (T-243, withSummaryApplied, one more read); the same function here, so Claude's list equals Home's.
      const saved = await (deps.saved ?? latestBriefing)(ctx.client, ctx.laneId).catch(() => null);
      const mail = withSummaryApplied(view.mail, saved);
      if (!mail.access) return { data: { status: "no_access", top: [], still_waiting: [], more: 0 }, sources: [], ...env, notes: [] };
      const row = (a: (typeof mail.attention)[number]) => {
        const th = a.thread;
        const at = Date.parse(th.receivedAt);
        const received = Number.isNaN(at) ? null : new Date(at);
        return {
          id: th.messageId,
          mailbox: UUID.test(th.connectionId) ? th.connectionId : null,
          kind: a.kind,
          reason: clip(a.reason, 200) ?? "",
          from: clip(th.fromName, 150) ?? clip(th.fromAddress, 150) ?? "(unknown sender)",
          subject: clip(th.subject, 300) ?? "(no subject)",
          received_at: received?.toISOString() ?? null,
          received_display: received ? DATE_TIME.format(received) : null,
          unread: th.unreadCount > 0,
        };
      };
      const top = mail.attention.slice(0, 5).filter((a) => isMessageId(a.thread.messageId) && a.thread.messageId.length <= 200).map(row);
      const waiting = mail.stillWaiting.slice(0, 10).filter((a) => isMessageId(a.thread.messageId) && a.thread.messageId.length <= 200).map(row);
      const source = (r: ReturnType<typeof row>) => {
        const url = inAppLink(ctx.laneId, r.id);
        return { kind: "email", id: r.id, label: r.subject, detail: `${r.from}${r.received_display ? ` · ${r.received_display}` : ""}`.slice(0, 200), ...(r.unread ? { unread: true } : {}), ...(url ? { url } : {}) };
      };
      log("list_attention_mail", "ok");
      return { data: { status: "ok", top, still_waiting: waiting, more: mail.more }, sources: [...top, ...waiting].map(source), ...env, notes: [] };
    },
  } satisfies ToolDescriptor<Record<string, never>>;
}

/** Registers the three tools. Call once per request: the `read_mail` counter belongs to the registry it is registered in (one question), so two requests never share it. */
export function registerClaireTools(registry: ToolRegistry, deps: ClaireToolDeps): ToolRegistry {
  const counter = newCounters();
  registry.register(searchMailTool(deps, counter) as unknown as ToolDescriptor);
  registry.register(readMailTool(deps, counter) as unknown as ToolDescriptor);
  registry.register(attentionMailTool(deps, counter) as unknown as ToolDescriptor);
  return registry;
}
