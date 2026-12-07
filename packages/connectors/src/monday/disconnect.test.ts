// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
// The Monday disconnect closes what the portal holds for the connection (T-381): the purgers run after the token is deleted, a failing purger is logged by class only and never blocks, and a connection of
// another lane or provider reaches no purger.
import { describe, expect, it, vi } from "vitest";
import { createMondayDisconnect } from "./disconnect";

const USER = "00000000-0000-4000-8000-0000000000a1";
const CONN = "00000000-0000-4000-8000-000000000c01";
const conn = (over: Record<string, unknown> = {}) => ({ id: CONN, provider: "monday", lane_id: "PKG", ...over });
const logger = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() });

describe("disconnect with purgers", () => {
  it("deletes the token first, then closes the connection's open actions, for this lane and connection only", async () => {
    const order: string[] = [];
    const purge = vi.fn(async () => void order.push("purge"));
    const d = createMondayDisconnect({
      loader: { loadConnection: async () => conn() as never },
      vault: { revokeToken: async () => (order.push("revoke"), true) } as never,
      purgers: [{ name: "monday_actions", purge }],
    });
    expect(await d("PKG", CONN, USER)).toBe(true);
    expect(order).toEqual(["revoke", "purge"]);
    expect(purge).toHaveBeenCalledWith("PKG", CONN);
  });
  it("a purger that fails is logged by its name only and the disconnect still succeeds", async () => {
    const log = logger();
    const d = createMondayDisconnect({
      loader: { loadConnection: async () => conn() as never },
      vault: { revokeToken: async () => true } as never,
      purgers: [{ name: "monday_actions", purge: async () => { throw new Error("secret detail CANARY-purge"); } }],
      logger: log as never,
    });
    expect(await d("PKG", CONN, USER)).toBe(true);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("CANARY-purge");
    expect(log.warn.mock.calls[0]?.[1]).toMatchObject({ laneId: "PKG", connectionId: CONN, purger: "monday_actions" });
  });
  it("a row of another provider, or a bad user, reaches no purger and no vault call", async () => {
    const purge = vi.fn();
    const revoke = vi.fn();
    const d = createMondayDisconnect({ loader: { loadConnection: async () => conn({ provider: "quickbooks" }) as never }, vault: { revokeToken: revoke } as never, purgers: [{ name: "monday_actions", purge }] });
    await expect(d("PKG", CONN, USER)).rejects.toMatchObject({ info: { kind: "not_found" } });
    await expect(d("PKG", CONN, "nope")).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(purge).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });
});
