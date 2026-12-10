// The Signal Messages page's reads (T-396; docs/specs/signal.md 9.1, 9.2, 11), for the SIGNED-IN person in ONE company. DATABASE ONLY: nothing here calls the bridge (the page never reads from Signal); everything
// comes through the person's own session (RLS) from three `core` readers (supabase migration 20261219130000): `signal_conversation_list`, `signal_message_page` (security invoker, so the Signal tables' row security
// decides: the owner of the connection at AAL2, nobody else, not an administrator of the company) and `signal_page_state` (the policy flag, and the bridge's last reading for the owner of a connection only).
// Names, titles and message text are untrusted (rule 9): they are cleaned of control and bidirectional characters here and drawn as React text only; nothing of a message reaches a log or an error.
// Pure over `deps`, so the page, the updates route, the group fan-out and the tests share one definition; the real dependencies are in lib/signal-texts-real.ts.
import { createHash } from "node:crypto";
import { AuthError, type Guards } from "@nichols/core/auth";
import type { LaneId } from "@nichols/core";
import type { LaneClient } from "@nichols/core/lane-router";
import { displayText } from "./display-text";
import { listTime } from "./teams-format";
import { SIGNAL_LIST_LIMIT, SIGNAL_MAX_PAGES, SIGNAL_PAGE_SIZE, SIGNAL_PREVIEW_MAX, SIGNAL_PREVIEW_TEXT } from "./signal-texts-text";
import type { SignalSettingsLite } from "./signal-connection";

type Db = Pick<LaneClient, "schema">;
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
const rpcOf = (client: Db): Rpc => {
  const core = client.schema("core");
  return core.rpc.bind(core) as unknown as Rpc;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isConversationId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export type SignalKind = "text" | "view_once" | "attachment_only" | "sticker" | "unsupported" | "deleted";
const KINDS: readonly string[] = ["text", "view_once", "attachment_only", "sticker", "unsupported", "deleted"];

const iso = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
/** Clean display text: control and bidirectional characters removed (the Teams/Mail rule). */
const clean = (v: unknown): string => (typeof v === "string" ? displayText(v) : "");

// ---------------------------------------------------------------- the rows
export type SignalConversationRow = {
  id: string;
  /** The person's own connection that holds the conversation (T-398: the composer's gates are the connection's). */
  connectionId: string;
  group: boolean;
  /** The conversation's name as last received, cleaned; "" when unknown (the component says "Unknown contact"). */
  title: string;
  at: string | null;
  /** The list's time, worked out when the page loaded (America/New_York). */
  time: string;
  unread: boolean;
  /** The one-line preview: the text cut at 120 characters for a text message, else the fixed line of its kind; "" when nothing is left to preview. */
  preview: string;
  previewFromSelf: boolean;
  previewTimed: boolean;
};
export type SignalMessageRow = {
  id: string;
  fromSelf: boolean;
  /** Group sender, cleaned; "" when unknown. */
  sender: string;
  at: string;
  kind: SignalKind;
  /** The text of a text message, cleaned; null for every other kind (the database returns none). */
  body: string | null;
  attachments: number;
  edited: boolean;
  /** The timer's end, when the message disappears. */
  expiresAt: string | null;
  viaPortal: boolean;
};

function conversationRow(r: Record<string, unknown>, nowMs: number): SignalConversationRow | null {
  if (!isConversationId(r.id) || !isConversationId(r.connection_id) || (r.kind !== "direct" && r.kind !== "group")) return null;
  const at = iso(r.last_message_at);
  const kind = typeof r.preview_kind === "string" && KINDS.includes(r.preview_kind) ? (r.preview_kind as SignalKind) : null;
  let preview = "";
  if (kind === "text") preview = clean(r.preview_text).replace(/\s+/g, " ").trim().slice(0, SIGNAL_PREVIEW_MAX);
  else if (kind !== null) preview = SIGNAL_PREVIEW_TEXT[kind];
  return {
    id: r.id,
    connectionId: r.connection_id,
    group: r.kind === "group",
    title: clean(r.title).trim(),
    at,
    time: at === null ? "" : listTime(at, nowMs),
    unread: r.unread === true,
    preview,
    previewFromSelf: r.preview_from_self === true,
    previewTimed: r.preview_timed === true,
  };
}

function messageRow(r: Record<string, unknown>): SignalMessageRow | null {
  const at = iso(r.sent_at);
  if (typeof r.id !== "string" || at === null || typeof r.kind !== "string" || !KINDS.includes(r.kind)) return null;
  const kind = r.kind as SignalKind;
  const attachments = typeof r.attachment_count === "number" && Number.isInteger(r.attachment_count) && r.attachment_count > 0 ? Math.min(r.attachment_count, 100) : 0;
  return {
    id: r.id,
    fromSelf: r.from_self === true,
    sender: clean(r.author_name).trim(),
    at,
    kind,
    body: kind === "text" && typeof r.body === "string" ? displayText(r.body) : null,
    attachments,
    edited: iso(r.edited_at) !== null,
    expiresAt: iso(r.expires_at),
    viaPortal: r.via === "portal",
  };
}

// ---------------------------------------------------------------- the reads
/** The person's own conversations of one company, newest first. Throws on a database error (the callers say "could not be loaded": an outage is never an empty list). */
export async function readConversations(client: Db, laneId: string, nowMs: number): Promise<SignalConversationRow[]> {
  const { data, error } = await rpcOf(client)("signal_conversation_list", { p_lane: laneId, p_limit: SIGNAL_LIST_LIMIT });
  if (error || !Array.isArray(data)) throw new Error("signal conversations unavailable");
  return (data as Record<string, unknown>[]).flatMap((r) => {
    const row = typeof r === "object" && r !== null ? conversationRow(r, nowMs) : null;
    return row ? [row] : [];
  });
}

/** The newest `count` messages of one of the person's own conversations (oldest first), and whether there are older ones. */
export async function readMessages(client: Db, laneId: string, conversationId: string, count: number): Promise<{ messages: SignalMessageRow[]; more: boolean }> {
  const { data, error } = await rpcOf(client)("signal_message_page", { p_lane: laneId, p_conversation: conversationId, p_limit: count + 1 });
  if (error || !Array.isArray(data)) throw new Error("signal messages unavailable");
  const rows = (data as Record<string, unknown>[]).flatMap((r) => {
    const row = typeof r === "object" && r !== null ? messageRow(r) : null;
    return row ? [row] : [];
  });
  return { messages: rows.slice(0, count).reverse(), more: rows.length > count };
}

export type SignalBridgeReading = { reachable: boolean; checkedAt: string | null; programReleasedOn: string | null; droppedTotal: number; };
export type SignalPageState = { keepsText: boolean; bridge: SignalBridgeReading | null };

/** The policy flag and (for the owner of a connection) the bridge's last reading. Null when the database answers no row (below AAL2 or not a member). Throws on a database error. */
export async function readPageState(client: Db, laneId: string): Promise<SignalPageState | null> {
  const { data, error } = await rpcOf(client)("signal_page_state", { p_lane: laneId });
  if (error || !Array.isArray(data)) throw new Error("signal state unavailable");
  const r = data[0] as Record<string, unknown> | undefined;
  if (!r || typeof r !== "object") return null;
  const bridge: SignalBridgeReading | null =
    typeof r.reachable === "boolean"
      ? {
          reachable: r.reachable,
          checkedAt: iso(r.checked_at),
          programReleasedOn: typeof r.program_released_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.program_released_on) ? r.program_released_on : null,
          droppedTotal: typeof r.dropped_total === "number" && Number.isInteger(r.dropped_total) && r.dropped_total > 0 ? r.dropped_total : 0,
        }
      : null;
  return { keepsText: r.keeps_text === true, bridge };
}

export type OwnConnection = { id: string; status: "active" | "degraded" | "reconnect_required" | "other"; linkedAt: string | null; /** `features.signal_send` of the connection (T-398). */ sendGranted: boolean };
/** The person's OWN Signal connections in the company (the owner branch of RLS; the filter says so too). */
export async function readOwnConnections(client: Db, laneId: string, userId: string): Promise<OwnConnection[]> {
  const { data, error } = await client
    .schema("core")
    .from("connections")
    .select("id, status, created_at, features")
    .eq("lane_id", laneId)
    .eq("provider", "signal")
    .eq("owner_user_id", userId)
    .not("status", "in", "(pending,disconnected)")
    .order("created_at", { ascending: true });
  if (error || !Array.isArray(data)) throw new Error("signal connections unavailable");
  return (data as { id?: unknown; status?: unknown; created_at?: unknown; features?: unknown }[]).flatMap((r) =>
    typeof r.id === "string"
      ? [
          {
            id: r.id,
            status: r.status === "active" || r.status === "degraded" || r.status === "reconnect_required" ? r.status : ("other" as const),
            linkedAt: iso(r.created_at),
            sendGranted: typeof r.features === "object" && r.features !== null && (r.features as { signal_send?: unknown }).signal_send === true,
          },
        ]
      : [],
  );
}

// ---------------------------------------------------------------- what the page shows
export type SignalBand = { kind: "unlinked" | "unreachable" | "too_old" | "attention" } | { kind: "dropped"; count: number };

export type SignalOpen = { id: string; title: string; group: boolean; messages: SignalMessageRow[]; more: boolean; pages: number };

export type SignalPageView =
  | { kind: "not_set_up" | "paused" | "not_kept" | "cannot_link" | "not_linked" | "unavailable" | "group_only" }
  | {
      kind: "linked";
      linkedAt: string | null;
      bands: SignalBand[];
      conversations: SignalConversationRow[];
      open: SignalOpen | null;
      /** The id asked for was not one of the person's own conversations. */
      missing: boolean;
      stamp: string;
      /** What the composer's gates need (T-398), all from the same reads: the person's connections, the company's `send` feature, the bridge reading. No secret, no name. */
      send: SignalSendInputs;
    };

/** The page's own reads that decide whether the composer is drawn (lib/signal-send-gates.ts adds the approvals facts and the step-up). */
export type SignalSendInputs = { connections: OwnConnection[]; laneSendFeature: boolean; bridge: SignalBridgeReading | null; keepsText: boolean };

export type SignalTextsDeps = {
  guards: () => Promise<Pick<Guards, "requireLane" | "requireRole">>;
  /** The company's Signal settings through the person's own session (null: no `signal` section). */
  settings: (client: Db, laneId: string) => Promise<SignalSettingsLite | null>;
  now?: () => number;
};

/** The bands above the list (spec 9.1): what is wrong with the person's connection or the bridge, in one fixed sentence each. */
export function bandsFor(connections: readonly OwnConnection[], bridge: SignalBridgeReading | null, nowMs: number): SignalBand[] {
  const bands: SignalBand[] = [];
  if (connections.some((c) => c.status === "reconnect_required")) bands.push({ kind: "unlinked" });
  if (bridge !== null) {
    const released = bridge.programReleasedOn === null ? Number.NaN : Date.parse(`${bridge.programReleasedOn}T00:00:00Z`);
    const tooOld = !Number.isNaN(released) && Math.floor((nowMs - released) / 86_400_000) > 90;
    if (!bridge.reachable) bands.push({ kind: "unreachable" });
    else if (tooOld) bands.push({ kind: "too_old" });
    else if (connections.some((c) => c.status === "degraded")) bands.push({ kind: "attention" });
    if (bridge.droppedTotal > 0) bands.push({ kind: "dropped", count: bridge.droppedTotal });
  } else if (connections.some((c) => c.status === "degraded")) bands.push({ kind: "attention" });
  return bands;
}

/** A short opaque value that changes when the list, the newest messages or one of their edits or deletes changes (what the updates route and the page compare). Never shown, never stored. */
export function stampOf(conversations: readonly SignalConversationRow[], newest: readonly SignalMessageRow[]): string {
  const h = createHash("sha256");
  for (const c of conversations) h.update(`${c.id}|${c.at ?? ""}|${c.unread ? 1 : 0}|${c.preview}|${c.title};`);
  h.update("#");
  for (const m of newest.slice(-SIGNAL_PAGE_SIZE)) h.update(`${m.id}|${m.kind}|${m.edited ? 1 : 0}|${m.at}|${m.body ?? ""};`);
  return h.digest("hex").slice(0, 24);
}

const NOT_AUTH = (e: unknown): boolean => e instanceof AuthError;

/** The pages count of an address (`?pages=`): 1 to SIGNAL_MAX_PAGES, anything else is 1. */
export function pagesOf(raw: unknown): number {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== "string" || !/^\d{1,2}$/.test(v)) return 1;
  const n = Number(v);
  return n >= 1 && n <= SIGNAL_MAX_PAGES ? n : 1;
}

/**
 * The company page (T-401: `surface: "group"` is the group Messages page's pane for one company's conversation; the one difference is that `show_in_company: false` does not hide it there). Order: the company check (the person's session at AAL2 and membership), the company's `signal` settings, then in parallel the person's own connections, the policy and bridge state, the
 * person's role for linking and the person's own conversation list and open conversation (row security answers nothing to anyone but the owner, so reading them early costs nothing and shows nothing extra).
 */
export async function signalPageWith(laneId: string, query: { conv?: unknown; pages?: unknown }, deps: SignalTextsDeps, surface: "company" | "group" = "company"): Promise<SignalPageView> {
  const nowMs = (deps.now ?? Date.now)();
  try {
    const g = await deps.guards();
    const ctx = await g.requireLane(laneId as LaneId);
    const client = ctx.client as Db;
    const settings = await deps.settings(client, laneId);
    if (settings === null) return { kind: "not_set_up" };
    // T-402: `show_in_company: false` puts Signal on the group's Messages page only. The company's own page says so and reads nothing more; the group page's pane (`surface: "group"`) is not affected.
    if (surface === "company" && settings.enabled && settings.showInCompany === false) return { kind: "group_only" };
    const conv = typeof query.conv === "string" && isConversationId(query.conv) ? query.conv : null;
    const pages = pagesOf(query.pages);
    const [mine, state, mayLink, conversations, opened] = await Promise.all([
      readOwnConnections(client, laneId, ctx.session.userId),
      readPageState(client, laneId),
      g.requireRole(laneId as LaneId, [...settings.linkRoles]).then(
        () => true,
        (e: unknown) => {
          if (NOT_AUTH(e)) return false;
          throw e;
        },
      ),
      readConversations(client, laneId, nowMs),
      conv === null ? Promise.resolve(null) : readMessages(client, laneId, conv, SIGNAL_PAGE_SIZE * pages),
    ]);
    if (!settings.enabled) return mine.length === 0 ? { kind: "not_set_up" } : { kind: "paused" };
    if (state === null) return { kind: "unavailable" };
    if (!state.keepsText) return { kind: "not_kept" };
    if (mine.length === 0) return mayLink ? { kind: "not_linked" } : { kind: "cannot_link" };
    const bands = bandsFor(mine, state.bridge, nowMs);
    const row = conv === null ? null : (conversations.find((c) => c.id === conv) ?? null);
    const open: SignalOpen | null = row !== null && opened !== null ? { id: row.id, title: row.title, group: row.group, messages: opened.messages, more: opened.more, pages } : null;
    return {
      kind: "linked",
      linkedAt: mine[0]?.linkedAt ?? null,
      bands,
      conversations,
      open,
      missing: conv !== null && open === null,
      stamp: stampOf(conversations, open?.messages ?? []),
      send: { connections: mine, laneSendFeature: settings.features.includes("send"), bridge: state.bridge, keepsText: state.keepsText },
    };
  } catch (e) {
    if (e instanceof AuthError) {
      if (e.reason === "forbidden") return { kind: "not_set_up" };
      throw e; // a missing session or second factor is the lane check's redirect
    }
    console.error("[signal-texts] page failed:", e instanceof Error ? e.name : typeof e); // the class only, never a message
    return { kind: "unavailable" };
  }
}

// ---------------------------------------------------------------- the group page (spec 9.2)
export type GroupSignalRow = { id: string; group: boolean; title: string; at: string | null; time: string; unread: boolean; preview: string };
export type GroupSignalRead = { rows: GroupSignalRow[]; /** The company's bridge cannot be reached (one line); the kept conversations are still listed. */ unreachable: boolean };

/**
 * One company's conversations for the group list, or null when the company is silent there (no `signal` section, not enabled, not shown in the group, text not kept, or the person has no connection of their
 * own). The caller (lib/group-home.ts) attaches the company: a row carries only an id, which the page turns into `/<CODE>/texts?conv=<id>` for the company the result belongs to.
 */
export async function signalGroupWith(laneId: string, deps: SignalTextsDeps): Promise<GroupSignalRead | null> {
  const nowMs = (deps.now ?? Date.now)();
  const g = await deps.guards();
  const ctx = await g.requireLane(laneId as LaneId); // the company's own check first: a company the person cannot open is never read
  const client = ctx.client as Db;
  const settings = await deps.settings(client, laneId);
  if (settings === null || !settings.enabled || settings.showInGroup === false) return null;
  const [state, rows] = await Promise.all([readPageState(client, laneId), readConversations(client, laneId, nowMs)]);
  if (state === null || !state.keepsText) return null;
  if (state.bridge === null && rows.length === 0) return null; // no connection of the person's own (the bridge reading is only given to an owner)
  return {
    rows: rows.map((r) => ({ id: r.id, group: r.group, title: r.title, at: r.at, time: r.time, unread: r.unread, preview: r.preview })),
    unreachable: state.bridge !== null && !state.bridge.reachable,
  };
}
