// T-368: Claire reads Teams chats. Two read tools for the chat, under the `teams` policy category (D-114: off for a company until its lane policy lists it) and the `own_mail` view:
//   list_teams_chats   the first page of chats of the person's OWN Teams accounts of this company (title, last activity, unread, a short preview of the last message)
//   read_teams_chat    the newest messages of ONE chat (live; never stored, cached across requests, logged, audited or put in an address: rule 6)
// Everything that comes from a chat (names, titles, text) is untrusted data (rule 9): not in `trustedFields`, so the loop wraps it. Nothing is written to Microsoft and no read marker is
// written (effect `read`, rule 5; the portal's own marker is moved only by the Messages page's POST route, which these tools never call).
//
// The checks the Teams page's READ path makes before it calls Microsoft, and how each tool makes them with the SAME functions (none is re-implemented):
//   1. session at AAL2 + lane membership          the route (lib/assistant.ts: requireLane) and the policy gate (core.ai_tool_gate, again before every tool call)
//   2. a role that may connect its own account    `teamsSectionFor` -> `guards.requireRole(lane, MAIL_CONNECT_ROLES)` (the real guard is passed in; a refusal is "no access")
//   3. the `messages` module is shown for the co. `loadLaneGate(client, lane).visible("messages")` (what `ModuleGate` asks)
//   4. Teams is enabled for the company + a supported cloud, and the company lists `chat_read`    `teamsSectionFor` -> `messagesStateOf` (the page's own state machine: paused / not set up / reconnect)
//   5. the connection is the person's OWN account in THIS lane, usable, with `chat_read`          `loadTeamsRows` under the person's own lane client (RLS; `mine`) -> `ownAccounts`
//   6. the reader's own owner check               `listChats` / `listMessages` / `openChat` are always called with `ctx.userId` (the connector's guard checks it against the connection row before a token is read)
// plus the policy category `teams` (gate, before the tool runs) and the tool's own bounds. Check 5 is lock (a) and check 6 is lock (b) of `read_teams_chat`; both are required.
import { createHash } from "node:crypto";
import { z } from "zod";
import { IN_APP_LINK, type ToolDescriptor, type ToolRegistry } from "@nichols/ai/tools";
import { nodesToPlainText } from "@nichols/connectors/teams-pure";
import type { TeamsLaneView } from "@nichols/connectors/teams-settings";
import type { Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { clip, DATE_TIME, TIMED_OUT } from "./claire-tools";
import { displayText } from "./display-text";
import { loadLaneGateStrict } from "./lane-modules";
import { isConnId } from "./teams-accounts";
import { decodeChatKey, encodeChatKey } from "./teams-chat-key";
import { loadChatLists, loadConversation, type ChatRowView } from "./teams-chats";
import { teamsSectionFor, type TeamsConnectionView } from "./teams-connection";
import { messagesStateOf, type MessagesAccount } from "./teams-messages";
import { compareRows } from "./teams-row-order";
import { withTimeout } from "./with-timeout";

export const MAX_TEAMS_ACCOUNTS = 3;
export const TEAMS_LIST_LIMIT_MS = 10_000;
export const TEAMS_READ_LIMIT_MS = 15_000;
/** Member reads the chat list may spend when Graph refuses the combined expand (the page spends 20): only titles depend on them. */
export const LIST_MEMBER_READS = 5;
export const PREVIEW_CHARS = 200;
export const MESSAGE_CHARS = 1_000;
export const RESULT_CHARS = 8_000;
export const MAX_TEAMS_READS_PER_QUESTION = 3;
/** Per question (per request): at most this many chat lists; a refused call counts and makes no provider call. */
export const MAX_TEAMS_LISTS_PER_QUESTION = 2;
/** Fixed words: the same for "not yours", "another company", "unknown", "malformed" and "refused by the owner check". */
export const TEAMS_NOT_FOUND = "not found";
export const TEAMS_LIMIT_REACHED = "limit reached for this question";

type Db = Pick<LaneClient, "schema">;

export type ClaireTeamsDeps = {
  /** The real guard (lib/guards): the page's own role check runs inside `teamsSectionFor`. */
  requireRole: Guards["requireRole"];
  now?: () => Date;
  /** Whether the company shows the `messages` module (default: the lane gate the Messages page uses, read STRICTLY: a config that cannot be read means "not available", L5). */
  moduleVisible?: (client: Db, laneId: string) => Promise<boolean>;
  /** The two reads of `teamsSectionFor` (defaults: the page's own `loadTeamsRows` and the lane's Teams settings). */
  load?: (client: Db, laneId: string, userId: string) => Promise<TeamsConnectionView[]>;
  lane?: (laneId: LaneId) => Promise<TeamsLaneView | null>;
  /** Tool name and an outcome word only. Never a value. */
  log?: (tool: string, outcome: string) => void;
  listLimitMs?: number;
  readLimitMs?: number;
};

const defaultLog = (tool: string, outcome: string) => console.info("[claire]", tool, outcome);

type Own = { kind: "ok"; accounts: MessagesAccount[] } | { kind: "not_available" | "not_connected" | "unavailable" };

/** Checks 2 to 5: the person's own usable Teams accounts of this company that can read chats, or why there are none. */
async function ownChatAccounts(deps: ClaireTeamsDeps, ctx: { laneId: LaneId; userId: string; client: Db }): Promise<Own> {
  try {
    const visible = await (deps.moduleVisible ?? (async (c, l) => (await loadLaneGateStrict(c, l))?.visible("messages") === true))(ctx.client, ctx.laneId);
    if (!visible) return { kind: "not_available" };
    const view = await teamsSectionFor({ requireRole: deps.requireRole }, ctx.laneId, deps.load, deps.lane, { keepEmpty: true });
    const state = messagesStateOf(view);
    if (state.kind === "unavailable") return { kind: "unavailable" };
    if (state.kind === "not_connected" || state.kind === "reconnect") return { kind: "not_connected" };
    if (state.kind !== "connected") return { kind: "not_available" };
    if (!state.laneFeatures.includes("chat_read")) return { kind: "not_available" };
    const accounts = state.accounts.filter((a) => a.usable && a.has.includes("chat_read"));
    return accounts.length === 0 ? { kind: "not_connected" } : { kind: "ok", accounts };
  } catch {
    return { kind: "unavailable" };
  }
}

const NOT_OWN_WORDS: Record<"not_available" | "not_connected" | "unavailable", string> = {
  not_available: "Teams is not available for you in this company.",
  not_connected: "You have no Teams account signed in for this company.",
  unavailable: "Teams could not be checked just now.",
};

const sourceEnvelope = (now: Date) => ({ asOf: now.toISOString(), freshness: "live" as const });

/** The Teams page's own address for an open chat; undefined when it would not pass the source rule. Built from validated values only. */
export function chatLink(laneId: string, conn: string, key: string): string | undefined {
  const p = `/${laneId}/messages?conn=${conn}&chat=${key}`;
  return isConnId(conn) && decodeChatKey(key) !== null && IN_APP_LINK.test(p) ? p : undefined;
}

/** A source id that is short and the same for the same chat of the same account: a hash of the pair (the key itself can be long). */
const sourceId = (conn: string, key: string): string => `${conn}:${createHash("sha256").update(`${conn}\u0000${key}`).digest("hex").slice(0, 40)}`;

/** True when the key decodes with the page's key function and encodes back to itself. */
const keyRoundTrips = (key: string): boolean => {
  const id = decodeChatKey(key);
  return id !== null && encodeChatKey(id) === key;
};

const timeLabel = (iso: string | null): string | null => {
  const t = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(t) ? null : DATE_TIME.format(new Date(t));
};

export function listTeamsChatsTool(deps: ClaireTeamsDeps, counter: { lists: number } = { lists: 0 }) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  return {
    name: "list_teams_chats",
    description:
      "List this person's own Microsoft Teams chats in this company, newest first: title, last activity, whether unread, and a short preview of the last message. " +
      "Use it to find which chat to read with read_teams_chat (pass back its account and chat exactly). Only when Teams is in the tool categories available. At most 2 per question.",
    category: "teams",
    effect: "read",
    requiredView: "own_mail",
    args: z.strictObject({
      limit: z.number().int().min(1).max(20).default(10),
      unread_only: z.boolean().optional(),
    }),
    resultStore: "refs_only",
    // `account` is a connection uuid and `chat` an encoded chat id (checked by decodeChatKey); read_teams_chat needs both back exactly. Titles, previews and account names are wrapped.
    trustedFields: ["status", "message", "count", "chats[].account", "chats[].chat", "chats[].last_activity", "chats[].last_activity_display", "chats[].unread"],
    async run(ctx, args) {
      const t = now();
      const notes: string[] = [];
      const env = sourceEnvelope(t);
      const none = (status: string, message: string) => ({ data: { status, message, count: 0, chats: [] as never[] }, sources: [], ...env, notes });
      // At most two per question, counted before anything else (every call, including the refused ones): the third makes no provider call.
      counter.lists += 1;
      if (counter.lists > MAX_TEAMS_LISTS_PER_QUESTION) {
        log("list_teams_chats", "limit_reached");
        return none("limit_reached", TEAMS_LIMIT_REACHED);
      }
      const own = await ownChatAccounts(deps, ctx);
      if (own.kind !== "ok") {
        log("list_teams_chats", own.kind);
        return none(own.kind, NOT_OWN_WORDS[own.kind]);
      }
      const accounts = own.accounts.slice(0, MAX_TEAMS_ACCOUNTS);
      if (own.accounts.length > MAX_TEAMS_ACCOUNTS) notes.push(`Only ${String(MAX_TEAMS_ACCOUNTS)} of your ${String(own.accounts.length)} Teams accounts were read.`);
      // One list per account, each with its own time limit; the page's own list function (rows, titles, unread rule with the portal's read markers) for a single source.
      const answers = await Promise.all(
        accounts.map(async (a, i) => {
          try {
            const r = await withTimeout(
              loadChatLists({ laneId: ctx.laneId, userId: ctx.userId, client: ctx.client }, [{ connectionId: a.connectionId, label: a.label, account: a.account, ord: i }], { memberReads: LIST_MEMBER_READS }),
              deps.listLimitMs ?? TEAMS_LIST_LIMIT_MS,
              TIMED_OUT,
            );
            return r !== TIMED_OUT && r.kind === "ok" ? r.rows : null;
          } catch {
            return null;
          }
        }),
      );
      const failed = answers.filter((a) => a === null).length;
      if (failed > 0) notes.push(failed === 1 ? "One Teams account could not be read." : `${String(failed)} Teams accounts could not be read.`);
      let rows: ChatRowView[] = answers.flatMap((a) => a ?? []).sort(compareRows);
      if (args.unread_only === true) rows = rows.filter((r) => r.unread);
      // A row whose account is not a connection id, or whose chat key does not survive the page's own encode/decode, is not given out (L6; chatLink checks the same).
      rows = rows.filter((r) => isConnId(r.conn) && accounts.some((a) => a.connectionId === r.conn) && keyRoundTrips(r.key)).slice(0, args.limit);
      const chats = rows.map((r) => {
        const at = r.at !== null && !Number.isNaN(Date.parse(r.at)) ? new Date(Date.parse(r.at)).toISOString() : null;
        return {
          account: r.conn,
          account_label: clip(r.account ?? accounts.find((a) => a.connectionId === r.conn)?.label, 120),
          chat: r.key,
          title: clip(r.title, 150) ?? "Chat",
          last_activity: at,
          last_activity_display: timeLabel(at),
          unread: r.unread,
          preview: clip(r.preview, PREVIEW_CHARS),
        };
      });
      log("list_teams_chats", failed > 0 ? "partial" : "ok");
      return {
        data: { status: "ok", count: chats.length, chats },
        sources: chats.flatMap((c) => {
          const url = chatLink(ctx.laneId, c.account, c.chat);
          return [
            {
              kind: "teams",
              id: sourceId(c.account, c.chat),
              label: c.title,
              detail: `${c.account_label ?? "Teams"}${c.last_activity_display ? ` · ${c.last_activity_display}` : ""}`.slice(0, 200),
              ...(c.unread ? { unread: true } : {}),
              ...(url !== undefined ? { url } : {}),
            },
          ];
        }),
        ...env,
        notes,
      };
    },
  } satisfies ToolDescriptor<{ limit: number; unread_only?: boolean }>;
}

export function readTeamsChatTool(deps: ClaireTeamsDeps, counter: { reads: number }) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  return {
    name: "read_teams_chat",
    description:
      "Read the newest messages of ONE of this person's Teams chats (live; at most 8,000 characters in all), by the account and chat that list_teams_chats returned. " +
      "Use only when the question needs the messages themselves. At most 3 per question. Reading does not mark anything as read.",
    category: "teams",
    effect: "read",
    requiredView: "own_mail",
    // Loose on purpose: anything malformed gets the fixed "not found" from the tool itself, never an argument error that tells the shape of a key.
    args: z.strictObject({
      account: z.string().min(1).max(100),
      chat: z.string().min(1).max(400),
    }),
    resultStore: "refs_only",
    trustedFields: ["status", "message", "count", "truncated", "messages[].at", "messages[].at_display", "messages[].edited", "messages[].attachments"],
    async run(ctx, args) {
      const t = now();
      const env = sourceEnvelope(t);
      const answer = (status: string, message: string) => ({ data: { status, message }, sources: [], ...env, notes: [] as string[] });
      // At most three per question, counted before anything else (every call, including the refused ones): the fourth makes no read.
      counter.reads += 1;
      if (counter.reads > MAX_TEAMS_READS_PER_QUESTION) {
        log("read_teams_chat", "limit_reached");
        return answer("limit_reached", TEAMS_LIMIT_REACHED);
      }
      // A malformed account or key never reaches Microsoft: decodeChatKey is the page's own check (canonical key, valid chat id).
      const chatId = decodeChatKey(args.chat);
      if (chatId === null || !isConnId(args.account)) {
        log("read_teams_chat", "not_found");
        return answer("not_found", TEAMS_NOT_FOUND);
      }
      // Lock (a): the account is one of THIS person's own usable Teams accounts in THIS company (read under their own lane client, RLS).
      const own = await ownChatAccounts(deps, ctx);
      const account = own.kind === "ok" ? own.accounts.find((a) => a.connectionId === args.account) : undefined;
      if (own.kind === "unavailable") {
        log("read_teams_chat", "unavailable");
        return answer("unavailable", "Teams could not be checked just now.");
      }
      if (account === undefined) {
        log("read_teams_chat", "not_found");
        return answer("not_found", TEAMS_NOT_FOUND);
      }
      // Lock (b): the reader is always called with the signed-in person, and checks it against the connection row before any token is read.
      const view = await withTimeout(
        loadConversation({ laneId: ctx.laneId, userId: ctx.userId, connectionId: account.connectionId, client: ctx.client }, chatId, args.chat, { laneListsCalls: false, connectionHasCalls: false }),
        deps.readLimitMs ?? TEAMS_READ_LIMIT_MS,
        TIMED_OUT,
      ).catch(() => null);
      if (view === TIMED_OUT) {
        log("read_teams_chat", "timeout");
        return answer("timeout", "The chat could not be read in time.");
      }
      if (view === null) {
        log("read_teams_chat", "error");
        return answer("unavailable", "The chat could not be read.");
      }
      if (view.kind !== "ok") {
        if (view.kind === "not_found" || view.kind === "forbidden") {
          log("read_teams_chat", "not_found");
          return answer("not_found", TEAMS_NOT_FOUND);
        }
        if (view.kind === "reconnect") {
          log("read_teams_chat", "reconnect");
          return answer("reconnect", "Your Teams sign-in needs to be renewed in Teams.");
        }
        if (view.kind === "busy") {
          log("read_teams_chat", "busy");
          return answer("busy", "Teams is busy; try again shortly.");
        }
        log("read_teams_chat", "error");
        return answer("unavailable", "The chat could not be read.");
      }
      // Newest first until the whole result is 8,000 characters; shown oldest first. No attachment or picture content: only a count.
      let used = 0;
      let cut = false;
      const kept: { from: string; at: string | null; at_display: string | null; text: string; edited: boolean; attachments: number }[] = [];
      for (const m of [...view.messages].reverse()) {
        if (m.deleted) continue;
        const raw = displayText(nodesToPlainText(m.nodes, MESSAGE_CHARS + 100)).trim();
        const chars = [...raw];
        const text = chars.length > MESSAGE_CHARS ? chars.slice(0, MESSAGE_CHARS).join("") : raw;
        if (text === "" && m.attachments.length === 0) continue;
        const from = m.mine ? "You" : (clip(m.sender, 120) ?? "(unknown sender)");
        const cost = [...text].length + [...from].length;
        if (used + cost > RESULT_CHARS) {
          cut = true;
          break;
        }
        used += cost;
        if (chars.length > MESSAGE_CHARS || m.truncated) cut = true;
        const at = Number.isNaN(Date.parse(m.at)) ? null : new Date(Date.parse(m.at)).toISOString();
        kept.push({ from, at, at_display: timeLabel(at), text, edited: m.edited, attachments: m.attachments.length });
      }
      kept.reverse();
      const title = clip(view.title, 150) ?? "Chat";
      const url = chatLink(ctx.laneId, account.connectionId, args.chat);
      log("read_teams_chat", "ok");
      return {
        data: { status: "ok", title, account_label: clip(account.label, 120), count: kept.length, truncated: cut, messages: kept },
        sources: [
          {
            kind: "teams",
            id: sourceId(account.connectionId, args.chat),
            label: title,
            detail: `Teams · ${clip(account.label, 120) ?? "chat"}`.slice(0, 200),
            ...(url !== undefined ? { url } : {}),
          },
        ],
        ...env,
        notes: view.nextBefore !== null || cut ? ["Only the newest messages of this chat were read."] : [],
      };
    },
  } satisfies ToolDescriptor<{ account: string; chat: string }>;
}

/** Registers the two tools. Call once per request: the `read_teams_chat` counter belongs to the registry it is registered in (one question), so two requests never share it. */
export function registerClaireTeamsTools(registry: ToolRegistry, deps: ClaireTeamsDeps): ToolRegistry {
  const counter = { reads: 0, lists: 0 };
  registry.register(listTeamsChatsTool(deps, counter) as unknown as ToolDescriptor);
  registry.register(readTeamsChatTool(deps, counter) as unknown as ToolDescriptor);
  return registry;
}
