// T-306 (spec 6.4, 16 tests 1 - 4): loadGroup. The access check of the group view: redirects for no session, AAL1, forbidden and "no group"; any other error is thrown.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));

const listLanes = vi.fn();
const requireSession = vi.fn();
vi.mock("@/lib/guards", () => ({ guards: async () => ({ listLanes, requireSession }) }));
const setting = { name: "Sample Group" as string | null, lanes: null as string[] | null };
vi.mock("@/lib/group-setting", () => ({ readGroupSetting: () => ({ ...setting }) }));

const { loadGroup } = await import("@/lib/group-page");

const AA = { laneId: "AA", name: "Alpha Co", dataPlane: "core" };
const BB = { laneId: "BB", name: "Beta Co", dataPlane: "core" };

beforeEach(() => {
  listLanes.mockReset();
  requireSession.mockReset();
  requireSession.mockResolvedValue({ userId: "u1" });
  setting.name = "Sample Group";
  setting.lanes = null;
});

describe("loadGroup", () => {
  it("returns the group, the full allowed list and the verified user", async () => {
    listLanes.mockResolvedValue([AA, BB]);
    expect(await loadGroup()).toEqual({ name: "Sample Group", members: [AA, BB], lanes: [AA, BB], userId: "u1" });
  });

  it("takes no argument and reads the companies only from the person's own list (a lane outside it can never be a member)", async () => {
    expect(loadGroup.length).toBe(0);
    listLanes.mockResolvedValue([AA, BB]);
    setting.lanes = ["AA", "BB", "CC"];
    expect((await loadGroup()).members.map((m) => m.laneId)).toEqual(["AA", "BB"]);
  });

  it("name unset: redirects to the landing page (option off)", async () => {
    listLanes.mockResolvedValue([AA, BB]);
    setting.name = null;
    await expect(loadGroup()).rejects.toThrow("REDIRECT /");
  });

  it("one company: redirects to the landing page", async () => {
    listLanes.mockResolvedValue([BB]);
    await expect(loadGroup()).rejects.toThrow("REDIRECT /");
  });

  it("a separate-plane company never counts", async () => {
    listLanes.mockResolvedValue([AA, { laneId: "NL", name: "Other", dataPlane: "nl" }]);
    await expect(loadGroup()).rejects.toThrow("REDIRECT /");
  });

  it("no session: /sign-in. AAL1: /mfa. forbidden: /", async () => {
    listLanes.mockRejectedValue(new AuthError("no_session"));
    requireSession.mockRejectedValue(new AuthError("no_session"));
    await expect(loadGroup()).rejects.toThrow("REDIRECT /sign-in");
    listLanes.mockRejectedValue(new AuthError("mfa_required"));
    requireSession.mockRejectedValue(new AuthError("mfa_required"));
    await expect(loadGroup()).rejects.toThrow("REDIRECT /mfa");
    listLanes.mockRejectedValue(new AuthError("forbidden"));
    requireSession.mockResolvedValue({ userId: "u1" });
    await expect(loadGroup()).rejects.toThrow("REDIRECT /");
  });

  it("any other error is thrown (an error page, never access and never a redirect)", async () => {
    listLanes.mockRejectedValue(new Error("lane list unavailable"));
    await expect(loadGroup()).rejects.toThrow("lane list unavailable");
  });
});
