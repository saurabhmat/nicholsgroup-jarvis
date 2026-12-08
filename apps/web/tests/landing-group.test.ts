// T-385: a person who has the group view lands on the group's Home; everyone else on their first company, as before. Synthetic lanes.
import { beforeEach, describe, expect, it, vi } from "vitest";

const setting = vi.hoisted(() => ({ value: { name: null as string | null, lanes: null as string[] | null } }));
vi.mock("@/lib/group-setting", () => ({ readGroupSetting: () => setting.value }));
let lanes: { laneId: string; name: string; dataPlane: string }[] = [];
vi.mock("@/lib/guards", () => ({
  guards: async () => ({
    listLanes: async () => lanes,
    requireLane: async () => {
      throw new Error("settings not readable in this test: every company counts as not limited");
    },
  }),
}));
const { entryPath, landingPath } = await import("@/lib/landing");
const { guards } = await import("@/lib/guards");

const lane = (laneId: string, dataPlane = "core") => ({ laneId, name: laneId, dataPlane });
beforeEach(() => {
  setting.value = { name: "Alpha Group", lanes: null };
  lanes = [lane("AA"), lane("BB")];
});

describe("entryPath", () => {
  it("is the group's Home for a person with two or more group companies", async () => {
    expect(await entryPath((await guards()) as never)).toBe("/group");
    expect(await landingPath("/")).toBe("/group");
    expect(await landingPath("/?utm=1")).toBe("/group");
  });
  it("keeps a page that was asked for", async () => {
    expect(await landingPath("/AA/inbox?thread=1")).toBe("/AA/inbox?thread=1");
  });
  it("is the first company when the group option is not set", async () => {
    setting.value = { name: null, lanes: null };
    expect(await landingPath("/")).toBe("/AA");
  });
  it("is the first company for a person with one company, or with one company of the group", async () => {
    lanes = [lane("BB")];
    expect(await landingPath("/")).toBe("/BB");
    lanes = [lane("AA"), lane("BB")];
    setting.value = { name: "Alpha Group", lanes: ["AA", "ZZ"] };
    expect(await landingPath("/")).toBe("/AA");
    lanes = [lane("AA"), lane("BB", "nl")];
    setting.value = { name: "Alpha Group", lanes: null };
    expect(await landingPath("/")).toBe("/AA");
  });
  it("is nothing for a person without a company", async () => {
    lanes = [];
    expect(await entryPath((await guards()) as never)).toBeUndefined();
    expect(await landingPath("/")).toBe("/");
  });
});
