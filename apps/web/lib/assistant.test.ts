import { describe, expect, it, vi } from "vitest";
import { createMockProvider } from "@nichols/ai/testing";
import { LLMProviderError } from "@nichols/ai";
import { AuthError } from "@nichols/core/auth";
import type { Audit, AuditEntry } from "@nichols/core/audit";
import { handleChat, takeChatTurn, toolCategories, type ChatDeps } from "./assistant";

const USER = "00000000-0000-4000-8000-000000000001";
const usage = { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };

function deps(over: Partial<{ requireLane: () => Promise<unknown>; configured: boolean; turn: Record<string, unknown>; replies: Parameters<typeof createMockProvider>[0] }> = {}) {
  const audits: AuditEntry[] = [];
  const rpc = async (fn: string) => {
    if (fn === "ai_chat_turn") return { data: over.turn ?? { allowed: true, reason: null, categories: ["email", "calendar"] }, error: null };
    if (fn === "ai_tool_gate") return { data: { allowed: true, reason: null, role: "owner" }, error: null };
    if (fn === "inbox_messages")
      return { data: [{ message_id: "m_1", from_name: "Dana", subject: "Board pack", received_at: "2026-11-10T13:05:00Z", is_read: false, is_important: true }], error: null };
    return { data: [], error: null };
  };
  const client = { schema: () => ({ rpc }) };
  const provider = createMockProvider(
    over.replies ?? [
      { status: "tool_use", stopReason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "list_recent_mail", input: {} }], usage, model: "m", requestId: null, latencyMs: 0 },
      { status: "completed", stopReason: "end_turn", content: [{ type: "text", text: "Dana sent the board pack." }], usage, model: "m", requestId: null, latencyMs: 0 },
    ],
  );
  const audit: Audit = { log: async (e) => void audits.push(e) };
  const d: ChatDeps = {
    guards: async () => ({
      requireSession: async () => ({ userId: USER }) as never,
      requireLane: (over.requireLane as never) ?? (async () => ({ session: { userId: USER }, laneId: "PKG", client })),
      listLanes: async () => [{ laneId: "PKG", name: "Pub K Group", dataPlane: "core" as const }],
    }),
    provider: () => (over.configured === false ? { configured: false, missing: ["ANTHROPIC_API_KEY"], refused: [] } : { configured: true, provider }),
    audit: () => audit,
    now: () => new Date("2026-11-10T15:00:00Z"),
  };
  return { d, provider, audits };
}

const req = (body: unknown, headers: Record<string, string> = {}) => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("http://localhost/api/lanes/PKG/assistant", {
    method: "POST",
    body: text,
    headers: { "content-type": "application/json", "content-length": String(new TextEncoder().encode(text).length), "sec-fetch-site": "same-origin", ...headers },
  });
};
const good = { messages: [{ role: "user", text: "Anything important?" }] };

describe("assistant chat route", () => {
  it("rejects malformed bodies before touching the session", async () => {
    let touched = false;
    const { d } = deps({
      requireLane: async () => {
        touched = true;
        return {};
      },
    });
    for (const body of ["not json", { messages: [] }, { messages: [{ role: "user", text: "a" }], laneId: "NL" }, "x".repeat(100_001)]) {
      expect((await handleChat(req(body), "PKG", d)).status).toBe(400);
    }
    expect(touched).toBe(false);
  });

  it("returns 401/403 from the guards (AAL1, non-member)", async () => {
    expect((await handleChat(req(good), "PKG", deps({ requireLane: async () => Promise.reject(new AuthError("mfa_required")) }).d)).status).toBe(403);
    expect((await handleChat(req(good), "NL", deps({ requireLane: async () => Promise.reject(new AuthError("forbidden")) }).d)).status).toBe(403);
    expect((await handleChat(req(good), "PKG", deps({ requireLane: async () => Promise.reject(new AuthError("no_session")) }).d)).status).toBe(401);
  });

  it("says not_configured when the AI group is missing", async () => {
    const res = await handleChat(req(good), "PKG", deps({ configured: false }).d);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("streams the answer with tool progress and in-app citations, audited", async () => {
    const { d, audits } = deps();
    const res = await handleChat(req(good), "PKG", d);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    const events = text.split("\n\n").filter(Boolean).map((f) => JSON.parse(f.split("\n")[1]?.slice(6) ?? "{}") as { type: string });
    expect(events.map((e) => e.type)).toEqual(["message.start", "tool.start", "tool.result", "citations", "text.delta", "citations", "grounding", "message.done"]);
    expect(text).toContain('"url":"/PKG/inbox/m_1"');
    expect(audits.map((a) => a.action)).toEqual(["assistant.tool_call.requested", "assistant.tool_call.succeeded"]);
  });

  it("refuses viewers, admin_technical, lanes without categories and rate-limited callers before any model call", async () => {
    for (const [turn, status] of [
      [{ allowed: false, reason: "forbidden", categories: [] }, 403],
      [{ allowed: false, reason: "mfa_required", categories: [] }, 403],
      [{ allowed: true, reason: null, categories: [] }, 503],
      [{ allowed: false, reason: "rate_limited", categories: [] }, 429],
    ] as const) {
      const { d, provider } = deps({ turn });
      expect((await handleChat(req(good), "PKG", d)).status).toBe(status);
      expect(provider.calls).toHaveLength(0);
    }
  });

  it("refuses cross-site, non-JSON, oversized and over-long requests", async () => {
    const { d, provider } = deps();
    expect((await handleChat(req(good, { "sec-fetch-site": "cross-site" }), "PKG", d)).status).toBe(403);
    expect((await handleChat(req(good, { "content-type": "text/plain" }), "PKG", d)).status).toBe(415);
    expect((await handleChat(req(good, { "content-length": "200000" }), "PKG", d)).status).toBe(400);
    const long = { messages: Array.from({ length: 7 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: "x".repeat(3900) })) };
    expect((await handleChat(req(long), "PKG", d)).status).toBe(400);
    expect(provider.calls).toHaveLength(0);
  });

  it("sends an error event with a code only when the provider fails", async () => {
    const { d } = deps({ replies: [new LLMProviderError("rate_limited")] });
    const text = await (await handleChat(req(good), "PKG", d)).text();
    expect(text).toContain('"type":"error","code":"rate_limited"');
    expect(text).not.toContain("LLM provider error");
  });
});

describe("tool categories only (T-220 security M2)", () => {
  const rpc = (data: unknown) => ({ schema: () => ({ rpc: async () => ({ data, error: null }) }) }) as never;
  it("a policy with only brain_import does not open the chat, and brain_import is never offered", async () => {
    expect(await takeChatTurn(rpc({ allowed: true, categories: ["brain_import"] }), "PKG")).toEqual({ allowed: false, reason: "unavailable" });
    expect(await takeChatTurn(rpc({ allowed: true, categories: ["email", "brain_import"] }), "PKG")).toEqual({ allowed: true, categories: ["email"] });
    expect(await toolCategories(rpc(["brain_import", "calendar"]), "PKG")).toEqual(["calendar"]);
    expect(await toolCategories(rpc(["brain_import"]), "PKG")).toEqual([]);
  });
});

describe("T-369: reads before the first model call, and the timing line", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const MARK = "ZEBRAMARKER-5521";

  it("the turn check, the company list and the brain context start together; a refused check still answers with no model call", async () => {
    for (const turn of [{ allowed: true, reason: null, categories: ["email"] }, { allowed: false, reason: "rate_limited", categories: [] }, { allowed: false, reason: "forbidden", categories: [] }, { allowed: true, reason: null, categories: [] }]) {
      const { d, provider } = deps({ turn });
      const events: string[] = [];
      let lanes = 0;
      const rpc = async (fn: string) => {
        if (fn === "ai_chat_turn") {
          events.push("turn:start");
          await sleep(30);
          events.push("turn:end");
          return { data: turn, error: null };
        }
        return { data: [], error: null };
      };
      const client = { schema: () => ({ rpc }) };
      const g = await d.guards();
      d.guards = async () => ({
        ...g,
        requireLane: async () => {
          lanes++;
          if (lanes > 1) {
            events.push("brain:start");
            await sleep(30);
            events.push("brain:end");
          }
          return { session: { userId: USER }, laneId: "PKG", client } as never;
        },
        listLanes: async () => {
          events.push("lanes:start");
          await sleep(30);
          events.push("lanes:end");
          return [{ laneId: "PKG", name: "Pub K Group", dataPlane: "core" as const }];
        },
      });
      const res = await handleChat(req(good), "PKG", d);
      await res.text();
      const firstEnd = events.findIndex((e) => e.endsWith(":end"));
      expect(events.slice(0, firstEnd).sort()).toEqual(["brain:start", "lanes:start", "turn:start"]);
      if (!turn.allowed || turn.categories.length === 0) {
        expect(res.status).toBeGreaterThanOrEqual(403);
        expect(res.headers.get("content-type")).not.toContain("event-stream");
        expect(provider.calls).toHaveLength(0);
      } else {
        expect(res.status).toBe(200);
      }
    }
  });

  it("logs one timing line of numbers and fixed words, never the question, a mail subject or the answer", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { d } = deps({
      replies: [
        { status: "tool_use", stopReason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "list_recent_mail", input: {} }, { type: "tool_use", id: "t2", name: `x_${MARK.toLowerCase().replace(/[^a-z0-9]/g, "")}`, input: {} }], usage, model: "m", requestId: null, latencyMs: 0 },
        { status: "completed", stopReason: "end_turn", content: [{ type: "text", text: `The answer holds ${MARK}.` }], usage: { inputTokens: 7, outputTokens: 3, cacheReadInputTokens: 2, cacheCreationInputTokens: 1 }, model: "m", requestId: null, latencyMs: 0 },
      ],
    });
    const g = await d.guards();
    const baseLane = g.requireLane;
    d.guards = async () => ({
      ...g,
      requireLane: async (l: string) => {
        const r = (await baseLane(l)) as unknown as { client: { schema: () => { rpc: (fn: string, a: unknown) => Promise<unknown> } } };
        const rpc = r.client.schema().rpc;
        return { ...r, client: { schema: () => ({ rpc: async (fn: string, a: unknown) => (fn === "inbox_messages" ? { data: [{ message_id: "m_1", from_name: "Dana", subject: `Subject ${MARK}`, received_at: "2026-11-10T13:05:00Z", is_read: false, is_important: true }], error: null } : rpc(fn, a)) }) } } as never;
      },
    });
    const res = await handleChat(req({ messages: [{ role: "user", text: `What about ${MARK}?` }] }), "PKG", d);
    expect(res.status).toBe(200);
    await res.text();
    const lines = spy.mock.calls.filter((c) => c[0] === "[assistant] timing");
    spy.mockRestore();
    expect(lines).toHaveLength(1);
    const logged = JSON.stringify(lines[0]);
    expect(logged).not.toContain(MARK);
    expect(logged).not.toContain(MARK.toLowerCase());
    const t = lines[0]?.[1] as { result: string; steps: number; tools: { tool: string; outcome: string; ms: number }[]; tokens: Record<string, number>; calls: unknown[]; checks_ms: number; total_ms: number };
    expect(t).toMatchObject({ result: "ok", steps: 2, tokens: { input: 8, output: 4, cache_read: 2, cache_write: 1 } });
    expect(t.tools.map((x) => x.tool).sort()).toEqual(["list_recent_mail", "unknown"]);
    expect(t.tools.every((x) => typeof x.ms === "number")).toBe(true);
    expect(typeof t.checks_ms).toBe("number");
    expect(typeof t.total_ms).toBe("number");
    // Only numbers and fixed words at every level.
    const fixed = /^(ok|error|unknown|[a-z_]+)$/;
    const walk = (v: unknown): void => {
      if (v === null || typeof v === "number") return;
      if (typeof v === "string") return void expect(v).toMatch(fixed);
      if (Array.isArray(v)) return v.forEach(walk);
      Object.values(v as object).forEach(walk);
    };
    walk(t);
  });
});
