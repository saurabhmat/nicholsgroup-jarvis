// T-322: the retention job deletes expired combined-summary copies. The Inngest route registers `brief.combined_summaries` (next to `brief.briefing_runs`) and the helper it calls passes the lane and nothing else
// to core.combined_summaries_purge (the job client only: the function is service_role only).
import { retentionRegistry } from "@nichols/connectors/retention";
import { purgeCombinedSummaries } from "@nichols/briefing/jobs";
import { describe, expect, it, vi } from "vitest";

describe("combined summaries retention", () => {
  it("the route registers brief.combined_summaries with the retention registry, next to brief.briefing_runs", async () => {
    await import("../app/api/inngest/route");
    const ids = retentionRegistry.list().map((t) => t.id);
    expect(ids).toContain("brief.combined_summaries");
    expect(ids).toContain("brief.briefing_runs");
    expect(retentionRegistry.list().filter((t) => t.id === "brief.combined_summaries")).toHaveLength(1);
  });

  it("the helper calls core.combined_summaries_purge with the lane and nothing else, and returns the count", async () => {
    const rpc = vi.fn(async () => ({ data: 3, error: null }));
    const schema = vi.fn(() => ({ rpc }));
    expect(await purgeCombinedSummaries({ schema } as never, "AA")).toBe(3);
    expect(schema).toHaveBeenCalledWith("core");
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("combined_summaries_purge", { p_lane: "AA" });
  });

  it("an error or an unexpected answer throws (the retention job records the failure; nothing is silently skipped)", async () => {
    await expect(purgeCombinedSummaries({ schema: () => ({ rpc: async () => ({ data: null, error: { message: "x" } }) }) } as never, "AA")).rejects.toThrow("combined summaries purge failed");
    await expect(purgeCombinedSummaries({ schema: () => ({ rpc: async () => ({ data: "3", error: null }) }) } as never, "AA")).rejects.toThrow();
  });
});
