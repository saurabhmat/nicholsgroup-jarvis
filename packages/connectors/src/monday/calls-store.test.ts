import { describe, expect, it } from "vitest";
import { createMondayCallStore } from "./calls-store";

const client = (calls: { fn: string; args: Record<string, unknown> }[], answer: { data: unknown; error: unknown } = { data: 7, error: null }) => {
  const schema = { rpc: async (fn: string, args: Record<string, unknown>) => (calls.push({ fn, args }), answer) };
  return async () => ({ schema: () => schema }) as never;
};

describe("Monday call counter store (spec 7.5)", () => {
  it("adds through core.monday_calls_add with the lane and the count", async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    expect(await createMondayCallStore(client(calls)).add("PKG", 3)).toBe(7);
    expect(calls).toEqual([{ fn: "monday_calls_add", args: { p_lane: "PKG", p_calls: 3 } }]);
  });
  it("reads today's count", async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    await createMondayCallStore(client(calls)).today("NL");
    expect(calls).toEqual([{ fn: "monday_calls_today", args: { p_lane: "NL" } }]);
  });
  it("refuses a bad lane or count before any call; a database failure is a fixed error without its text", async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const store = createMondayCallStore(client(calls));
    await expect(store.add("pkg" as never, 1)).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    await expect(store.add("PKG", -1)).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    await expect(store.add("PKG", 1001)).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(calls).toHaveLength(0);
    const failing = createMondayCallStore(client([], { data: null, error: { message: "secret detail" } }));
    const e = await failing.today("PKG").catch((x: unknown) => x as Error);
    expect((e as Error).message).toBe("The Monday call counter is unavailable");
  });
});
