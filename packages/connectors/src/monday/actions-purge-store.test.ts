// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
// The service-side closing of a Monday connection's open write actions (T-381): which function is called, with which lane and connection, and fixed errors.
import { describe, expect, it, vi } from "vitest";
import { createMondayActionsStore } from "./actions-purge-store";

const mk = (result: { data?: unknown; error?: unknown } | (() => never)) => {
  const calls: { schema: string; fn: string; args: Record<string, unknown> }[] = [];
  const client = { schema: (schema: string) => ({ rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ schema, fn, args }); return typeof result === "function" ? result() : { data: result.data ?? null, error: result.error ?? null }; } }) };
  return { calls, clientFor: vi.fn(async () => client as never) };
};
const CONN = "00000000-0000-4000-8000-000000000c01";
const ACT = "00000000-0000-4000-8000-000000000a01";

describe("the Monday action store", () => {
  it("closes one connection's open actions through the lane's job client and returns how many", async () => {
    const { calls, clientFor } = mk({ data: 2 });
    expect(await createMondayActionsStore(clientFor).purgeConnection("PKG", CONN)).toBe(2);
    expect(clientFor).toHaveBeenCalledWith("PKG");
    expect(calls).toEqual([{ schema: "core", fn: "monday_actions_purge_connection", args: { p_lane: "PKG", p_connection: CONN } }]);
  });
  it("an error or an unexpected value is a fixed transient error (never the database's text)", async () => {
    for (const r of [{ error: { code: "42501", message: "secret detail" } }, { data: "3" }, { data: -1 }, { data: 1.5 }, () => { throw new Error("secret detail"); }] as const) {
      const e = await createMondayActionsStore(mk(r as never).clientFor).purgeConnection("PKG", "c").then(() => null, (x: unknown) => x as { info: { kind: string; message: string } });
      expect(e?.info.kind).toBe("transient");
      expect(JSON.stringify(e)).not.toContain("secret detail");
    }
  });
  it("asks which created ids another action of the connection recorded (ids only) and refuses a malformed answer with fixed text", async () => {
    const { calls, clientFor } = mk({ data: ["5001"] });
    expect(await createMondayActionsStore(clientFor).claimedExternalIds("PKG", CONN, ACT, ["5001", "5002"])).toEqual(["5001"]);
    expect(calls).toEqual([{ schema: "core", fn: "act_claimed_external_ids", args: { p_lane: "PKG", p_connection: CONN, p_except: ACT, p_ids: ["5001", "5002"] } }]);
    for (const r of [{ error: { message: "secret detail" } }, { data: "5001" }, { data: [1] }, () => { throw new Error("secret detail"); }] as const) {
      const e = await createMondayActionsStore(mk(r as never).clientFor).claimedExternalIds("PKG", "c", "a", ["5001"]).then(() => null, (x: unknown) => x as { info: { kind: string } });
      expect(e?.info.kind).toBe("transient");
      expect(JSON.stringify(e)).not.toContain("secret detail");
    }
  });
});
