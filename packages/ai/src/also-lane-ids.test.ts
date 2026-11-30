// T-321: `alsoLaneIds` on LLMRequest and `laneIds` on LLMCallLog (a call that covers several lanes, spec group-summary §6.9).
import { describe, expect, it } from "vitest";
import { buildParams, createAnthropicProvider, LLMProviderError, type AnthropicLike, type LLMCallLog, type LLMRequest } from "./index";
import { createMockProvider } from "./testing";

const models = { analysis: "claude-sonnet-5-5", fast: "claude-haiku-5-5" };
const base: LLMRequest = { laneId: "AA", tier: "fast", messages: [{ role: "user", content: "SECRET-PROMPT-TEXT" }], maxTokens: 1500 };
const reply = {
  id: "m1",
  type: "message",
  role: "assistant",
  model: "claude-haiku-5-5",
  content: [{ type: "text", text: "SECRET-COMPLETION-TEXT" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  stop_details: null,
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: null, cache_creation_input_tokens: 2 },
  _request_id: "req_1",
};

function client(sent: unknown[]): AnthropicLike {
  const respond = async () => reply as never;
  return {
    messages: {
      create: (params) => {
        sent.push(params);
        return respond();
      },
      stream: () => {
        throw new Error("not used");
      },
    },
  };
}

describe("alsoLaneIds", () => {
  it("accepts valid codes and logs every lane, the call's own lane first", async () => {
    const logs: LLMCallLog[] = [];
    const sent: unknown[] = [];
    const p = createAnthropicProvider({ models, client: client(sent), logger: (e) => logs.push(e), apiKey: "sk-ant-test-KEY" });
    await p.complete({ ...base, alsoLaneIds: ["BB", "CC"] });
    expect(sent).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ laneId: "AA", laneIds: ["AA", "BB", "CC"], outcome: "ok" });
    const all = JSON.stringify(logs);
    for (const s of ["SECRET", "sk-ant"]) expect(all).not.toContain(s);
  });

  it("a call without alsoLaneIds logs [laneId] and an empty list behaves the same", async () => {
    const logs: LLMCallLog[] = [];
    const p = createAnthropicProvider({ models, client: client([]), logger: (e) => logs.push(e), apiKey: "k" });
    await p.complete(base);
    await p.complete({ ...base, alsoLaneIds: [] });
    expect(logs.map((l) => l.laneIds)).toEqual([["AA"], ["AA"]]);
  });

  it("refuses a bad or duplicate code before anything is sent", async () => {
    const sent: unknown[] = [];
    const logs: LLMCallLog[] = [];
    const p = createAnthropicProvider({ models, client: client(sent), logger: (e) => logs.push(e), apiKey: "k" });
    for (const also of [["bb"], ["BB;DROP"], ["TOOLONGLANE"], [""], ["BB", "BB"], ["AA"], ["BB", "AA"], [7 as unknown as string], "BB" as unknown as string[]]) {
      await expect(p.complete({ ...base, alsoLaneIds: also })).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(sent).toHaveLength(0);
    expect(logs.every((l) => l.outcome === "error" && l.errorCode === "invalid_request")).toBe(true);
  });

  it("buildParams and the mock provider apply the same validation, and the code list is not sent to the API", async () => {
    expect(() => buildParams({ ...base, alsoLaneIds: ["BB", "bb"] }, "m")).toThrow(LLMProviderError);
    expect(JSON.stringify(buildParams({ ...base, alsoLaneIds: ["BB"] }, "m"))).not.toContain("alsoLaneIds");
    const mock = createMockProvider();
    await expect(mock.complete({ ...base, alsoLaneIds: ["AA"] })).rejects.toMatchObject({ code: "invalid_request" });
    await mock.complete({ ...base, alsoLaneIds: ["BB"] });
    expect(mock.calls[0]?.alsoLaneIds).toEqual(["BB"]);
  });

  it("a refused call logs only valid lane codes, never the raw value, and still reports invalid_request", async () => {
    const logs: LLMCallLog[] = [];
    const p = createAnthropicProvider({ models, client: client([]), logger: (e) => logs.push(e), apiKey: "k" });
    for (const also of ["AA" as unknown as string[], [42, "bad code", "BB"] as unknown as string[], { length: 1 } as unknown as string[]]) {
      await expect(p.complete({ ...base, alsoLaneIds: also })).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(logs).toHaveLength(3);
    expect(logs.map((l) => l.laneIds)).toEqual([["AA"], ["AA", "BB"], ["AA"]]);
    expect(JSON.stringify(logs)).not.toContain("bad code");
    expect(JSON.stringify(logs)).not.toContain("42");
  });
});
