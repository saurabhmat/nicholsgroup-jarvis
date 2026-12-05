// Assistant chat (T-105 demo scope, approved by Saurabh Nov 8, 2026). POST /api/lanes/:laneId/assistant streams one
// answer as server-sent events. Order: same-origin JSON request with a bounded body → body schema → AAL2 session + lane
// membership (guards) → core.ai_chat_turn (role owner/finance_operator with the assistant view, non-empty categories,
// per-minute turn limit: before any model work) → provider configured → runChatTurn (policy gate on every tool call,
// untrusted wrapping, no proposals). Nothing is stored (no conversations table yet); errors carry a code only, logs
// the class only.
import { chatRequestSchema, runChatTurn, type ChatEvent } from "@nichols/ai/chat";
import type { ProviderResult } from "@nichols/ai/config";
import { TOOL_CATEGORIES, createPolicyGate, createToolRegistry, registerAssistantTools } from "@nichols/ai/tools";
import { LLMProviderError } from "@nichols/ai";
import type { Audit } from "@nichols/core/audit";
import { createBrainStore, loadBrainPromptContext, type BrainPromptContext, type ClientFor } from "@nichols/brain/server";
import { authErrorResponse, type Guards } from "@nichols/core/auth";
import { registerClaireTools, type ClaireMailReaders } from "./claire-tools";
import { registerClaireTeamsTools } from "./claire-teams-tools";

export const MAX_BODY_BYTES = 100_000;
/** Total history characters per request (cost bound; each turn may make up to 6 model calls). */
export const MAX_HISTORY_CHARS = 24_000;

type Rpc = { schema: (s: "core") => { rpc: (fn: string, a: { p_lane: string }) => PromiseLike<{ data: unknown; error: unknown }> } };

/** The chat-turn gate (core.ai_chat_turn). Any error fails closed as "unavailable". */
export async function takeChatTurn(client: Rpc, laneId: string): Promise<{ allowed: true; categories: string[] } | { allowed: false; reason: string }> {
  try {
    const { data, error } = await client.schema("core").rpc("ai_chat_turn", { p_lane: laneId });
    const v = (!error && data && typeof data === "object" ? data : {}) as { allowed?: unknown; reason?: unknown; categories?: unknown };
    if (v.allowed === true && Array.isArray(v.categories)) {
      // Tool categories only: a policy category that is not a tool (brain_import, T-220) never opens the chat.
      const categories = v.categories.filter((c): c is string => typeof c === "string" && (TOOL_CATEGORIES as readonly string[]).includes(c));
      if (categories.length > 0) return { allowed: true, categories };
    }
    return { allowed: false, reason: v.reason === "rate_limited" ? "rate_limited" : v.reason === "forbidden" || v.reason === "mfa_required" ? "forbidden" : "unavailable" };
  } catch {
    return { allowed: false, reason: "unavailable" };
  }
}

export type ChatDeps = {
  guards: () => Promise<Pick<Guards, "requireSession" | "requireLane" | "listLanes"> & Partial<Pick<Guards, "requireRole">>>;
  provider: () => ProviderResult;
  audit: () => Audit;
  now: () => Date;
  /** T-367: the facade's mail search and read, with the owner argument required. Without it the three mail tools are not registered. */
  mail?: ClaireMailReaders;
  /** T-368: turns the two Teams read tools on (they still run only for a company whose policy lists `teams`: the tool list and the gate both check it). The reader and the checks are the Messages page's own. */
  teams?: boolean;
  /** Overall time allowed for loading brain context before the turn goes on without it (default 1500 ms). */
  brainTimeoutMs?: number;
};

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The tool categories the caller may use in the lane ([] when none or on any error: fail closed). */
export async function toolCategories(client: Rpc, laneId: string): Promise<string[]> {
  try {
    const { data, error } = await client.schema("core").rpc("ai_tool_categories", { p_lane: laneId });
    return !error && Array.isArray(data) ? data.filter((c): c is string => typeof c === "string" && (TOOL_CATEGORIES as readonly string[]).includes(c)) : [];
  } catch {
    return [];
  }
}

function errorCode(e: unknown): Extract<ChatEvent, { type: "error" }>["code"] {
  if (e instanceof LLMProviderError) {
    if (e.code === "aborted") return "aborted";
    if (e.code === "rate_limited" || e.code === "overloaded") return "rate_limited";
  }
  return "unavailable";
}

/** Resolves with the value, or { ok: false } on timeout or any failure (brain context is optional). */
async function withTimeout<T>(p: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false; reason: "timeout" | "load_failed" }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ ok: false; reason: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), ms);
  });
  try {
    return await Promise.race([p.then((value) => ({ ok: true as const, value })), timeout]);
  } catch {
    return { ok: false, reason: "load_failed" };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleChat(request: Request, laneId: string, deps: ChatDeps): Promise<Response> {
  // Same-origin JSON only (no cross-site simple POSTs), size known before reading.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return json(403, { error: "forbidden" });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return json(415, { error: "invalid_request" });
  const declared = Number(request.headers.get("content-length") ?? "NaN");
  if (!Number.isFinite(declared) || declared <= 0 || declared > MAX_BODY_BYTES) return json(400, { error: "invalid_request" });
  const raw = await request.text().catch(() => "");
  if (raw.length === 0 || new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return json(400, { error: "invalid_request" });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid_request" });
  }
  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) return json(400, { error: "invalid_request" });
  if (parsed.data.messages.reduce((n, m) => n + m.text.length, 0) > MAX_HISTORY_CHARS) return json(400, { error: "too_long" });

  let g: Awaited<ReturnType<ChatDeps["guards"]>>;
  let client: Awaited<ReturnType<Guards["requireLane"]>>["client"];
  let userId: string;
  const authStarted = Date.now();
  try {
    g = await deps.guards();
    const lane = await g.requireLane(laneId);
    client = lane.client;
    userId = lane.session.userId;
  } catch (e) {
    const res = authErrorResponse(e);
    if (res) return res;
    console.error("[assistant] unavailable:", e instanceof Error ? e.name : typeof e);
    return json(503, { error: "unavailable" });
  }

  // T-369: three independent reads start together and are awaited together. The turn check still decides first: when it
  // refuses, nothing of the other two is used (no model work, no stream).
  // Brain context (T-212): the caller's own About-Me and Preferences (home lane, D-28) and this lane's own pages, read
  // through the session-bound lane client. Any failure only means fewer notes, never a failed turn. The employee
  // block belongs to employee runs (T-213), not to this chat.
  const g2 = g;
  const clients = new Map<string, ReturnType<ClientFor>>(); // one requireLane per lane for this turn
  const clientFor: ClientFor = (l) => {
    let c = clients.get(l);
    if (c === undefined) {
      c = g2.requireLane(l).then((r) => r.client as never);
      clients.set(l, c);
    }
    return c;
  };
  const brainStore = createBrainStore({ clientFor, laneSettingsFor: async () => null });
  const checksStarted = Date.now();
  const authMs = checksStarted - authStarted;
  const [turn, lanes, brainCtx] = await Promise.all([
    // Before any model work: who may chat here, with which tool categories, within the turn limit.
    takeChatTurn(client as unknown as Rpc, laneId),
    g.listLanes().catch(() => []),
    withTimeout((async () => loadBrainPromptContext(brainStore, { userId, lanes: [laneId] }))(), deps.brainTimeoutMs ?? 1500),
  ]);
  const checksMs = Date.now() - checksStarted;
  if (!turn.allowed) {
    if (turn.reason === "rate_limited") return json(429, { error: "rate_limited" });
    if (turn.reason === "forbidden") return json(403, { error: "forbidden" });
    return json(503, { error: "unavailable" });
  }
  const categories = turn.categories;
  const p = deps.provider();
  if (!p.configured) return json(503, { error: "not_configured" });
  const laneName = lanes.find((l) => l.laneId === laneId)?.name ?? laneId;
  const brain: BrainPromptContext =
    brainCtx.ok ? brainCtx.value : { brainUser: null, laneBrain: {}, notes: [brainCtx.reason] };
  if (brain.notes.some((n) => n !== "no_home_lane")) console.info("[assistant] brain context notes:", brain.notes.join(","));

  // T-367: a registry per request, so the read_mail counter ("at most 5 per question") is per request.
  const registry = registerAssistantTools(createToolRegistry(), deps.now);
  if (deps.mail) registerClaireTools(registry, { readers: deps.mail, now: deps.now });
  // T-368: the `teams` category is checked by the tool list (categories) and by the gate before every call; the tools also need the real role guard.
  if (deps.teams === true && g.requireRole) registerClaireTeamsTools(registry, { requireRole: g.requireRole.bind(g), now: deps.now });
  const gate = createPolicyGate({
    registry,
    audit: deps.audit(),
    requireSession: () => g.requireSession(),
    requireLane: (l) => g.requireLane(l),
  });

  // T-369: one timing line per question: numbers and fixed words only (no lane, user, question, answer or mail text).
  const turnStarted = authStarted;
  const calls: { step: number; ms: number; first_text_ms: number | null }[] = [];
  const toolTimes: { tool: string; outcome: string; ms: number }[] = [];
  const tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (e: ChatEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
        } catch {
          open = false;
        }
      };
      let result = "ok";
      try {
        await runChatTurn({
          provider: p.provider,
          gate,
          registry,
          laneId,
          laneName,
          categories,
          request: parsed.data,
          now: deps.now(),
          emit,
          signal: request.signal,
          userId,
          brain: { brainUser: brain.brainUser, laneBrain: brain.laneBrain, brainNotes: brain.notes },
          onModelCall: (m) => {
            calls.push({ step: m.step, ms: m.ms, first_text_ms: m.firstTextMs });
            tokens.input += m.usage.inputTokens;
            tokens.output += m.usage.outputTokens;
            tokens.cache_read += m.usage.cacheReadInputTokens;
            tokens.cache_write += m.usage.cacheCreationInputTokens;
          },
          // The tool name is logged only when it is one the registry knows (a model-chosen name is never written down).
          onToolDone: (t) => toolTimes.push({ tool: registry.get(t.tool) ? t.tool : "unknown", outcome: t.outcome, ms: t.ms }),
          onPrompt: (p) => {
            if (p.dropped.length || p.truncated.length) console.info("[assistant] brain blocks trimmed:", p.dropped.length, p.truncated.join(","));
          },
        });
      } catch (e) {
        result = "error";
        console.error("[assistant] turn failed:", e instanceof LLMProviderError ? e.code : e instanceof Error ? e.name : typeof e);
        emit({ type: "error", code: errorCode(e) });
      } finally {
        console.info("[assistant] timing", { result, auth_ms: authMs, checks_ms: checksMs, total_ms: Date.now() - turnStarted, steps: calls.length, calls, tools: toolTimes, tokens });
        open = false;
        try {
          controller.close();
        } catch {
          // already closed (client went away)
        }
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}
