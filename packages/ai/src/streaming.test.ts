// T-369: the answer is streamed (provider), and the loop / chat events that follow from it.
import type { Audit } from "@nichols/core/audit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runChatTurn, CHAT_EFFORT, type ChatEvent } from "./chat";
import { createAnthropicProvider, type AnthropicLike, type LLMRequest } from "./index";
import { createMockProvider, streamingReply } from "./testing";
import { createPolicyGate } from "./tools/gate";
import { runToolLoop } from "./tools/loop";
import { createToolRegistry } from "./tools/registry";
import type { LLMContentBlock, LLMResult } from "./types";

const models = { analysis: "claude-sonnet-5-5", fast: "claude-haiku-5-5" };
const base: LLMRequest = { laneId: "PKG", tier: "analysis", messages: [{ role: "user", content: "q" }], maxTokens: 1000 };
const usage = { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
const message = (text = "Hello world") =>
  ({
    id: "m1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: null, cache_creation_input_tokens: 2 },
  }) as never;

type Listener = (d: string, snap: string) => void;
/** A fake SDK client whose stream emits the given events to its `text` listeners (thinking / tool input never use `text`). */
function streamClient(opts: { deltas?: string[]; failAfter?: boolean; onSignal?: (s: AbortSignal | undefined) => void; final?: unknown }) {
  const seen: { kind: "create" | "stream"; params: Record<string, unknown> }[] = [];
  const client: AnthropicLike = {
    messages: {
      create: async (params) => {
        seen.push({ kind: "create", params: params as never });
        return message();
      },
      stream: (params, options) => {
        seen.push({ kind: "stream", params: params as never });
        opts.onSignal?.(options?.signal);
        const listeners: Listener[] = [];
        return {
          on(_e, l) {
            listeners.push(l);
            return this;
          },
          request_id: "req_s",
          finalMessage: async () => {
            let snap = "";
            for (const d of opts.deltas ?? []) {
              snap += d;
              for (const l of listeners) l(d, snap);
              await Promise.resolve();
            }
            if (opts.failAfter) throw new Error("stream broke");
            return (opts.final ?? message(snap)) as never;
          },
        };
      },
    },
  };
  return { client, seen };
}

describe("provider onTextDelta (T-369)", () => {
  it("passes each text delta in order and returns the same result as without the callback", async () => {
    const f = streamClient({ deltas: ["Hel", "lo ", "world"] });
    const p = createAnthropicProvider({ models, client: f.client, logger: () => undefined });
    const got: string[] = [];
    const streamed = await p.complete({ ...base, onTextDelta: (t) => got.push(t) });
    expect(got).toEqual(["Hel", "lo ", "world"]);
    expect(f.seen.map((s) => s.kind)).toEqual(["stream"]);
    const plain = await p.complete(base);
    expect(f.seen.map((s) => s.kind)).toEqual(["stream", "create"]);
    expect({ ...streamed, requestId: null, latencyMs: 0 }).toEqual({ ...plain, requestId: null, latencyMs: 0 });
    expect(streamed).toMatchObject({ requestId: "req_s", status: "completed" });
  });

  it("builds the same request params with and without the callback", async () => {
    const f = streamClient({ deltas: ["a"] });
    const p = createAnthropicProvider({ models, client: f.client, logger: () => undefined });
    await p.complete({ ...base, effort: "low", onTextDelta: () => undefined });
    await p.complete({ ...base, effort: "low" });
    expect(f.seen[0]?.params).toEqual(f.seen[1]?.params);
    expect(JSON.stringify(f.seen[0]?.params)).not.toContain("onTextDelta");
  });

  it("does not stream (or listen) when no callback is given", async () => {
    const f = streamClient({});
    const p = createAnthropicProvider({ models, client: f.client, logger: () => undefined });
    await p.complete(base);
    expect(f.seen.map((s) => s.kind)).toEqual(["create"]);
  });

  it("stops delivering after an abort", async () => {
    const ctl = new AbortController();
    const f = streamClient({ deltas: ["one", "two", "three"] });
    const p = createAnthropicProvider({ models, client: f.client, logger: () => undefined });
    const got: string[] = [];
    await p.complete({ ...base, signal: ctl.signal, onTextDelta: (t) => { got.push(t); ctl.abort(); } });
    expect(got).toEqual(["one"]);
  });

  it("fails after a delivered delta with the existing error code and does not try again", async () => {
    const f = streamClient({ deltas: ["Hel"], failAfter: true });
    const logs: string[] = [];
    const p = createAnthropicProvider({ models, client: f.client, logger: (e) => logs.push(e.errorCode ?? "ok") });
    const got: string[] = [];
    await expect(p.complete({ ...base, onTextDelta: (t) => got.push(t) })).rejects.toMatchObject({ code: "unknown" });
    expect(got).toEqual(["Hel"]);
    expect(f.seen).toHaveLength(1); // the provider has no retry of its own; the SDK retries only before a response begins
    expect(logs).toEqual(["unknown"]);
  });

  it("a callback that throws does not break the call", async () => {
    const f = streamClient({ deltas: ["a", "b"] });
    const p = createAnthropicProvider({ models, client: f.client, logger: () => undefined });
    const r = await p.complete({ ...base, onTextDelta: () => { throw new Error("x"); } });
    expect(r.status).toBe("completed");
  });
});

const res = (status: LLMResult["status"], content: LLMContentBlock[]): LLMResult =>
  ({ status, stopReason: status === "tool_use" ? "tool_use" : "end_turn", content, usage, model: "m", requestId: null, latencyMs: 0 }) as LLMResult;
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
const USER = "00000000-0000-4000-8000-000000000001";

function loopSetup(opts: { delayMs?: number } = {}) {
  const reg = createToolRegistry();
  const log: string[] = [];
  const mk = (name: string, effect: "read" | "propose" = "read") =>
    reg.register({
      name,
      description: name,
      category: "finance",
      effect,
      requiredView: "finance",
      args: z.strictObject({ n: z.string() }),
      resultStore: "full",
      trustedFields: ["display"],
      run: async (_ctx: unknown, args: { n: string }) => {
        log.push(`begin:${args.n}`);
        await new Promise((r) => setTimeout(r, args.n === "slow" ? 60 : 10));
        log.push(`end:${args.n}`);
        return { data: { display: args.n }, sources: [{ kind: "k", id: `id_${args.n}`, label: args.n }], asOf: "2026-11-08T00:00:00Z", freshness: "cached" as const, notes: [] };
      },
    } as never);
  mk("lookup");
  const audit: Audit = { log: async () => undefined };
  const client = { schema: () => ({ rpc: async () => ({ data: { allowed: true, reason: null, role: "owner" }, error: null }) }) };
  const gate = createPolicyGate({
    registry: reg,
    audit,
    requireSession: async () => ({ userId: USER }),
    requireLane: async () => ({ session: { userId: USER }, client: client as never }),
  });
  return { reg, gate, log };
}
const use = (id: string, n: string): LLMContentBlock => ({ type: "tool_use", id, name: "lookup", input: { n } });

describe("tool loop streaming and side-by-side lookups (T-369)", () => {
  it("emits text deltas before the step ends and passes the effort on every call", async () => {
    const s = loopSetup();
    const order: string[] = [];
    const provider = createMockProvider([
      streamingReply(["Let me ", "look."], res("tool_use", [{ type: "text", text: "Let me look." }, use("a", "x")]), async () => { order.push("wait"); await tick(); }),
      streamingReply(["Done."], res("completed", [{ type: "text", text: "Done." }])),
    ]);
    const out = await runToolLoop({
      provider, gate: s.gate, registry: s.reg, laneId: "PKG", tier: "fast", system: "s", messages: [{ role: "user", content: "q" }], categories: ["finance"], maxTokens: 100, effort: "low",
      hooks: { onTextDelta: (t, step) => order.push(`d${step}:${t}`), onText: (t, step) => order.push(`text${step}`), onToolStart: () => order.push("tool") },
    });
    expect(order).toEqual(["d1:Let me ", "wait", "d1:look.", "wait", "text1", "tool", "d2:Done.", "text2"]);
    expect(out.text).toBe("Let me look.Done.");
    expect(provider.calls.map((c) => c.effort)).toEqual(["low", "low"]);
  });

  it("runs the lookups of a step side by side and answers in tool-use order", async () => {
    const s = loopSetup();
    const provider = createMockProvider([res("tool_use", [use("a", "slow"), use("b", "fast")]), res("completed", [{ type: "text", text: "ok" }])]);
    const events: string[] = [];
    const out = await runToolLoop({
      provider, gate: s.gate, registry: s.reg, laneId: "PKG", tier: "fast", system: "s", messages: [{ role: "user", content: "q" }], categories: ["finance"], maxTokens: 100,
      hooks: { onToolStart: (c) => events.push(`start:${c.toolUseId}`), onToolResult: (c) => events.push(`result:${c.toolUseId}`) },
    });
    expect(s.log).toEqual(["begin:slow", "begin:fast", "end:fast", "end:slow"]); // overlapped
    expect(events).toEqual(["start:a", "start:b", "result:b", "result:a"]);
    const answers = provider.calls[1]?.messages.at(-1)?.content as { type: string; toolUseId: string }[];
    expect(answers.map((b) => b.toolUseId)).toEqual(["a", "b"]);
    expect(out.toolCalls.map((c) => c.toolUseId)).toEqual(["a", "b"]);
    expect(out.results.map((r) => r.toolUseId)).toEqual(["a", "b"]);
  });

  it("keeps a step with the allowed proposal tool one by one", async () => {
    const s = loopSetup();
    const provider = createMockProvider([res("tool_use", [use("a", "slow"), use("b", "fast")]), res("completed", [{ type: "text", text: "ok" }])]);
    await runToolLoop({
      provider, gate: s.gate, registry: s.reg, laneId: "PKG", tier: "fast", system: "s", messages: [{ role: "user", content: "q" }], categories: ["finance"], maxTokens: 100,
      proposal: { toolName: "lookup", args: { n: "slow" } } as never,
    });
    expect(s.log).toEqual(["begin:slow", "end:slow", "begin:fast", "end:fast"]);
  });
});

describe("chat events (T-369)", () => {
  function chatSetup(replies: Parameters<typeof createMockProvider>[0]) {
    const s = loopSetup();
    return { ...s, provider: createMockProvider(replies) };
  }
  const run = async (s: ReturnType<typeof chatSetup>, emit: (e: ChatEvent) => void) => {
    // The chat's category set is the real one; the fake `lookup` tool is in category finance, which the chat offers.
    await runChatTurn({ provider: s.provider, gate: s.gate, registry: s.reg, laneId: "PKG", laneName: "P", categories: ["finance"], request: { messages: [{ role: "user", text: "q" }] }, now: new Date("2026-11-10T15:00:00Z"), emit });
  };

  it("sends text pieces as they arrive, a paragraph break between steps, sources after each lookup, effort low", async () => {
    const s = chatSetup([
      streamingReply(["Checking", " now."], res("tool_use", [{ type: "text", text: "Checking now." }, use("a", "x"), use("b", "y")]), tick),
      streamingReply(["All ", "good."], res("completed", [{ type: "text", text: "All good." }]), tick),
    ]);
    const events: ChatEvent[] = [];
    await run(s, (e) => events.push(e));
    const types = events.map((e) => (e.type === "text.delta" ? `t:${e.text}` : e.type));
    expect(types).toEqual([
      "message.start", "t:Checking", "t: now.", "tool.start", "tool.start", "tool.result", "citations", "tool.result", "citations", "t:\n\nAll ", "t:good.", "citations", "grounding", "message.done",
    ]);
    const cites = events.filter((e): e is Extract<ChatEvent, { type: "citations" }> => e.type === "citations");
    expect(cites.map((c) => c.citations.length)).toEqual([1, 2, 2]);
    expect(s.provider.calls.map((c) => c.effort)).toEqual([CHAT_EFFORT, CHAT_EFFORT]);
    expect(CHAT_EFFORT).toBe("low");
  });

  it("a stopped (refused) step keeps the text already sent", async () => {
    const s = chatSetup([streamingReply(["Par", "tial"], { ...res("completed", [{ type: "text", text: "Partial" }]), status: "refused", stopReason: "refusal", refusal: { category: null } } as never)]);
    const events: ChatEvent[] = [];
    await run(s, (e) => events.push(e));
    expect(events.filter((e) => e.type === "text.delta").map((e) => (e as { text: string }).text).join("")).toBe("Partial");
    expect(events.at(-1)).toEqual({ type: "message.done", stop: "refused" });
  });

  it("text of a provider that sends no pieces still goes out whole", async () => {
    const s = chatSetup([res("completed", [{ type: "text", text: "Whole." }])]);
    const events: ChatEvent[] = [];
    await run(s, (e) => events.push(e));
    expect(events.filter((e) => e.type === "text.delta")).toEqual([{ type: "text.delta", text: "Whole." }]);
  });
});
