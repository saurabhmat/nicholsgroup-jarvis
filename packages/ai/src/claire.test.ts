// T-366: the assistant's name, and the optional display line of a source (never sent to the model).
import { describe, expect, it } from "vitest";
import { ASSISTANT_NAME } from "./assistant-name";
import { citationsOf } from "./chat";
import { ASSISTANT_RULES } from "./prompts";
import { mailTool } from "./tools/catalog";
import { toolResultContent } from "./tools/loop";
import { toolResultSchema, type ToolContext, type ToolResult } from "./tools/registry";

const NOW = new Date("2026-11-10T15:00:00Z");
const envelope = (sources: ToolResult<unknown>["sources"]): ToolResult<unknown> => ({ data: {}, sources, asOf: "2026-11-10T15:00:00Z", freshness: "cached", notes: [] });
const results = (sources: ToolResult<unknown>["sources"]) => [{ tool: mailTool(), toolUseId: "t", result: envelope(sources) }];

describe("the name", () => {
  it("is Claire, and opens the rules", () => {
    expect(ASSISTANT_NAME).toBe("Claire");
    expect(ASSISTANT_RULES.startsWith("You are Claire, the executive assistant inside")).toBe(true);
    expect(ASSISTANT_RULES).toContain("Saturday to Friday");
  });
});

describe("a source's detail line", () => {
  it("passes through to the citation when present, and is absent when not", () => {
    const [a, b] = citationsOf(results([{ kind: "email", id: "m_1", detail: "Dana · Tue, Nov 10, 8:05 AM" }, { kind: "email", id: "m_2" }]));
    expect(a?.detail).toBe("Dana · Tue, Nov 10, 8:05 AM");
    expect(b && "detail" in b).toBe(false);
  });
  it("is cut at 200 characters in the citation and refused above 200 by the tool envelope", () => {
    const long = "x".repeat(300);
    expect(citationsOf(results([{ kind: "email", id: "m_1", detail: long }]))[0]?.detail).toHaveLength(200);
    expect(toolResultSchema.safeParse(envelope([{ kind: "email", id: "m_1", detail: long }])).success).toBe(false);
    expect(toolResultSchema.safeParse(envelope([{ kind: "email", id: "m_1", detail: "x".repeat(200) }])).success).toBe(true);
  });
  it("never reaches the model", () => {
    const text = toolResultContent(mailTool(), envelope([{ kind: "email", id: "m_1", label: "Hi", detail: "SECRET-DETAIL-LINE" }]));
    expect(text).not.toContain("SECRET-DETAIL-LINE");
  });
  it("is filled by the mail tool as sender and time", async () => {
    const client = {
      schema: () => ({ rpc: async () => ({ data: [{ message_id: "m_1", from_name: "Dana Synthetic", subject: "Board pack", received_at: "2026-11-10T13:05:00Z", is_read: false }], error: null }) }),
    };
    const ctx = { laneId: "PKG", userId: "u", role: "owner", client } as unknown as ToolContext;
    const r = await mailTool(() => NOW).run(ctx, { filter: "important", limit: 5 });
    expect(r.sources[0]?.detail).toBe("Dana Synthetic · Tue, Nov 10, 8:05 AM");
    expect(toolResultSchema.safeParse(r).success).toBe(true);
  });
});
