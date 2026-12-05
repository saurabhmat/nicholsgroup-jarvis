// @vitest-environment jsdom
// T-366: the server part draws the launcher only on a "yes", and nothing on a "no" or any error.
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ guard: "ok" as "ok" | "throws", access: { allowed: true, usable: ["Email"] } }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/guards", () => ({
  guards: async () => ({
    requireLane: async () => {
      if (state.guard === "throws") throw new Error("no");
      return { client: {} };
    },
  }),
}));
vi.mock("@/lib/assistant-access", () => ({ assistantAccess: async () => state.access }));
vi.mock("@/components/claire-launcher", () => ({ ClaireLauncher: () => null }));
import { ClaireMount } from "./claire-mount";

afterEach(() => Object.assign(state, { guard: "ok", access: { allowed: true, usable: ["Email"] } }));
const run = async () => (await ClaireMount({ params: Promise.resolve({ laneId: "PKG" }) })) as { props?: { laneId: string; sources: string[] } } | null;

describe("ClaireMount", () => {
  it("draws the launcher with the usable sources on a yes", async () => {
    expect((await run())?.props).toEqual({ laneId: "PKG", sources: ["Email"] });
  });
  it("draws nothing on a no", async () => {
    state.access = { allowed: false, usable: [] };
    expect(await run()).toBeNull();
  });
  it("draws nothing on an error", async () => {
    state.guard = "throws";
    expect(await run()).toBeNull();
  });
});
