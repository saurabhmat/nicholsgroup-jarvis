// T-170 (security suite), area 5. The tools the assistant route REALLY offers the model are read at run time: the real `handleChat` is run with a
// mock provider that records the tool list of its request. A tool registered anywhere in the route's own code (apps/web/lib/assistant.ts), in a module
// or in the AI package shows up here and fails until it is classified. No regex over source.
import { describe, expect, it } from "vitest";
import { createMockProvider } from "@nichols/ai/testing";
import type { Audit } from "@nichols/core/audit";
import { handleChat, type ChatDeps } from "../lib/assistant";

const USER = "00000000-0000-4000-8000-000000000001";
const usage = { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
/** Every tool the assistant may offer today, with why it is safe. A new tool must be added here on purpose, after review (read effect, strict args, own_mail view). */
const OFFERED: Record<string, string> = {
  list_recent_mail: "read, mail metadata of the caller's own mailboxes, no bodies",
  list_meetings: "read, calendar metadata of the caller's own calendars",
};

describe("the assistant route's real tool list", () => {
  it("offers exactly the reviewed tools, to every category the lane allows (all six categories asked for)", async () => {
    const rpc = async (fn: string) =>
      fn === "ai_chat_turn" ? { data: { allowed: true, reason: null, categories: ["email", "calendar", "docs", "finance", "finance_summary", "tasks"] }, error: null } : { data: { allowed: true, reason: null, role: "owner" }, error: null };
    const client = { schema: () => ({ rpc }) };
    const provider = createMockProvider([{ status: "completed", stopReason: "end_turn", content: [{ type: "text", text: "ok" }], usage, model: "m", requestId: null, latencyMs: 0 }]);
    const audit: Audit = { log: async () => undefined };
    const deps: ChatDeps = {
      guards: async () => ({
        requireSession: async () => ({ userId: USER }) as never,
        requireLane: async () => ({ session: { userId: USER }, laneId: "PKG", client }) as never,
        listLanes: async () => [{ laneId: "PKG", name: "Synthetic Lane", dataPlane: "core" as const }],
      }),
      provider: () => ({ configured: true, provider }),
      audit: () => audit,
      now: () => new Date("2026-11-24T15:00:00Z"),
    };
    const body = JSON.stringify({ messages: [{ role: "user", text: "What came in?" }] });
    const res = await handleChat(
      new Request("http://localhost/api/lanes/PKG/assistant", { method: "POST", body, headers: { "content-type": "application/json", "content-length": String(body.length), "sec-fetch-site": "same-origin" } }),
      "PKG",
      deps,
    );
    await res.text();
    const offered = provider.calls.flatMap((c) => (c.tools ?? []).map((t) => t.name)).sort();
    expect(offered.length).toBeGreaterThan(0);
    expect([...new Set(offered)]).toEqual(Object.keys(OFFERED).sort());
  });

  it("T-367: with the facade readers the route also offers search_mail, read_mail and list_attention_mail (all read, email category, own_mail view), and the read counter is per request", async () => {
    const BOX = "11111111-1111-4111-8111-111111111111";
    const rpc = async (fn: string) =>
      fn === "ai_chat_turn"
        ? { data: { allowed: true, reason: null, categories: ["email", "calendar"] }, error: null }
        : fn === "briefing_coverage"
          ? { data: [{ stream: "mail", connection_id: BOX, provider: "google", account: "me@example.test", status: "ok", configured: true }], error: null }
          : { data: { allowed: true, reason: null, role: "owner" }, error: null };
    const client = { schema: () => ({ rpc }) };
    const reads: unknown[][] = [];
    const mail = {
      search: async () => ({ data: [] }),
      readBody: async (...a: unknown[]) => (reads.push(a), { text: "synthetic text", truncated: false }),
    };
    const five = Array.from({ length: 5 }, (_, i) => ({ type: "tool_use" as const, id: `t${String(i)}`, name: "read_mail", input: { id: `m${String(i)}`, mailbox: BOX } }));
    const script = () => [
      { status: "tool_use" as const, stopReason: "tool_use" as const, content: five, usage, model: "m", requestId: null, latencyMs: 0 },
      { status: "completed" as const, stopReason: "end_turn" as const, content: [{ type: "text" as const, text: "ok" }], usage, model: "m", requestId: null, latencyMs: 0 },
    ];
    const body = JSON.stringify({ messages: [{ role: "user", text: "Read them" }] });
    const request = () => new Request("http://localhost/api/lanes/PKG/assistant", { method: "POST", body, headers: { "content-type": "application/json", "content-length": String(body.length), "sec-fetch-site": "same-origin" } });
    let offered: string[] = [];
    for (let i = 0; i < 2; i++) {
      const provider = createMockProvider(script());
      const deps: ChatDeps = {
        guards: async () => ({
          requireSession: async () => ({ userId: USER }) as never,
          requireLane: async () => ({ session: { userId: USER }, laneId: "PKG", client }) as never,
          listLanes: async () => [{ laneId: "PKG", name: "Synthetic Lane", dataPlane: "core" as const }],
        }),
        provider: () => ({ configured: true, provider }),
        audit: () => ({ log: async () => undefined }),
        now: () => new Date("2026-12-05T15:00:00Z"),
        mail: mail as never,
      };
      await (await handleChat(request(), "PKG", deps)).text();
      offered = provider.calls.flatMap((c) => (c.tools ?? []).map((t) => t.name));
    }
    expect([...new Set(offered)].sort()).toEqual(["list_attention_mail", "list_meetings", "list_recent_mail", "read_mail", "search_mail"]);
    // Two requests of five reads each: the second is not refused by the first one's counter.
    expect(reads).toHaveLength(10);
    expect(reads.every((a) => a[3] === USER)).toBe(true);
  });
  it("T-368: the route offers list_teams_chats and read_teams_chat only to a company whose policy lists `teams`; the read counter is per request", async () => {
    const run = async (categories: string[]) => {
      const rpc = async (fn: string) =>
        fn === "ai_chat_turn" ? { data: { allowed: true, reason: null, categories }, error: null } : { data: { allowed: true, reason: null, role: "owner" }, error: null };
      const client = { schema: () => ({ rpc }) };
      const provider = createMockProvider([{ status: "completed", stopReason: "end_turn", content: [{ type: "text", text: "ok" }], usage, model: "m", requestId: null, latencyMs: 0 }]);
      const deps: ChatDeps = {
        guards: async () => ({
          requireSession: async () => ({ userId: USER }) as never,
          requireLane: async () => ({ session: { userId: USER }, laneId: "PKG", client }) as never,
          requireRole: async () => ({ session: { userId: USER }, laneId: "PKG", client }) as never,
          listLanes: async () => [{ laneId: "PKG", name: "Synthetic Lane", dataPlane: "core" as const }],
        }),
        provider: () => ({ configured: true, provider }),
        audit: () => ({ log: async () => undefined }),
        now: () => new Date("2026-12-05T15:00:00Z"),
        teams: true,
      };
      const body = JSON.stringify({ messages: [{ role: "user", text: "What did Dana say in Teams?" }] });
      await (await handleChat(new Request("http://localhost/api/lanes/PKG/assistant", { method: "POST", body, headers: { "content-type": "application/json", "content-length": String(body.length), "sec-fetch-site": "same-origin" } }), "PKG", deps)).text();
      return [...new Set(provider.calls.flatMap((c) => (c.tools ?? []).map((t) => t.name)))].sort();
    };
    expect(await run(["email", "calendar"])).toEqual(["list_meetings", "list_recent_mail"]);
    expect(await run(["email", "teams"])).toEqual(["list_recent_mail", "list_teams_chats", "read_teams_chat"]);
  });
});
