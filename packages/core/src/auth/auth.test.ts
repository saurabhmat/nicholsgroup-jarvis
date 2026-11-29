import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { LANE_ID, LaneAccessError, type LaneClient } from "../lane-router/index";
import { AuthError, authErrorResponse, createGuards, laneSegment, laneVerdict, totpVerifiedAt, type VerifiedSession } from "./index";

const SESSION: VerifiedSession = { userId: "00000000-0000-4000-8000-000000000001", accessToken: "tok", aal: "aal2", mfaVerifiedAt: 1_000_000 };

function laneClient(roleResult: { data: unknown; error: unknown }) {
  const rpc = vi.fn(async () => roleResult);
  const client = { schema: vi.fn(() => ({ rpc })) } as unknown as LaneClient;
  return { client, rpc };
}

const reason = (p: Promise<unknown>) => p.then(() => "resolved", (e: unknown) => (e instanceof AuthError ? `${String(e.status)} ${e.reason}` : String(e)));

describe("auth module", () => {
  it("imports server-only first", () => {
    expect(readFileSync(new URL("./index.ts", import.meta.url), "utf8").split("\n")[0]).toBe('import "server-only";');
  });
});

describe("requireSession", () => {
  it("returns a verified AAL2 session", async () => {
    expect(await createGuards(async () => SESSION).requireSession()).toBe(SESSION);
  });

  it("401 without a valid session; reader failures (outage, config) propagate instead of posing as no session", async () => {
    expect(await reason(createGuards(async () => null).requireSession())).toBe("401 no_session");
    expect(await reason(createGuards(async () => Promise.reject(new Error("auth service unavailable"))).requireSession())).toBe("Error: auth service unavailable");
  });

  it("403 mfa_required at AAL1 unless the page allows it", async () => {
    const guards = createGuards(async () => ({ ...SESSION, aal: "aal1" }));
    expect(await reason(guards.requireSession())).toBe("403 mfa_required");
    expect((await guards.requireSession({ allowAal1: true })).aal).toBe("aal1");
  });
});

describe("requireLane", () => {
  it("returns the lane client from the router for the session", async () => {
    const { client } = laneClient({ data: true, error: null });
    const getLaneClient = vi.fn(async () => client);
    const ctx = await createGuards(async () => SESSION, { getLaneClient }).requireLane("PKG");
    expect(ctx).toEqual({ session: SESSION, laneId: "PKG", client });
    expect(getLaneClient).toHaveBeenCalledWith("PKG", SESSION);
  });

  it("403 forbidden when the router refuses the lane", async () => {
    const getLaneClient = vi.fn(async () => {
      throw new LaneAccessError("not_allowed");
    });
    expect(await reason(createGuards(async () => SESSION, { getLaneClient }).requireLane("PKG"))).toBe("403 forbidden");
  });

  it("never asks the router at AAL1 or without a session", async () => {
    const getLaneClient = vi.fn();
    await reason(createGuards(async () => ({ ...SESSION, aal: "aal1" }), { getLaneClient }).requireLane("PKG"));
    await reason(createGuards(async () => null, { getLaneClient }).requireLane("PKG"));
    expect(getLaneClient).not.toHaveBeenCalled();
  });

  it("other router errors propagate (not masked as 403)", async () => {
    const getLaneClient = vi.fn(async () => {
      throw new Error("network down");
    });
    expect(await reason(createGuards(async () => SESSION, { getLaneClient }).requireLane("PKG"))).toBe("Error: network down");
  });
});

describe("requireRole", () => {
  it("checks core.has_lane_role for the session user and lane", async () => {
    const { client, rpc } = laneClient({ data: true, error: null });
    const guards = createGuards(async () => SESSION, { getLaneClient: async () => client });
    await guards.requireRole("PKG", ["owner", "finance_operator"]);
    expect(rpc).toHaveBeenCalledWith("has_lane_role", { p_uid: SESSION.userId, p_lane: "PKG", p_roles: ["owner", "finance_operator"] });
  });

  it("403 when the role check is false, errors, or no role is given", async () => {
    for (const result of [{ data: false, error: null }, { data: null, error: { message: "x" } }, { data: "true", error: null }]) {
      const { client } = laneClient(result);
      expect(await reason(createGuards(async () => SESSION, { getLaneClient: async () => client }).requireRole("PKG", ["owner"]))).toBe("403 forbidden");
    }
    const { client, rpc } = laneClient({ data: true, error: null });
    expect(await reason(createGuards(async () => SESSION, { getLaneClient: async () => client }).requireRole("PKG", []))).toBe("403 forbidden");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("authErrorResponse", () => {
  it("maps AuthError to a no-store JSON response and ignores other errors", async () => {
    const res = authErrorResponse(new AuthError("forbidden"));
    expect(res?.status).toBe(403);
    expect(res?.headers.get("cache-control")).toBe("no-store");
    expect(await res?.json()).toEqual({ error: "forbidden" });
    expect(authErrorResponse(new Error("x"))).toBeNull();
  });
});

describe("requireStepUp (T-020)", () => {
  const at = (seconds: number) => () => seconds * 1000;
  const guards = (session: VerifiedSession | null, nowSeconds: number) => createGuards(async () => session, { getLaneClient: vi.fn() }, at(nowSeconds));

  it("passes when the last TOTP code is within the window", async () => {
    expect(await guards(SESSION, 1_000_000 + 299).requireStepUp(300)).toBe(SESSION);
  });

  it("403 step_up_required when the code is older than the window, missing, or from the future", async () => {
    expect(await reason(guards(SESSION, 1_000_000 + 301).requireStepUp(300))).toBe("403 step_up_required");
    expect(await reason(guards({ ...SESSION, mfaVerifiedAt: null }, 1_000_000).requireStepUp(300))).toBe("403 step_up_required");
    expect(await reason(guards(SESSION, 1_000_000 - 31).requireStepUp(300))).toBe("403 step_up_required");
    expect(await guards(SESSION, 1_000_000 - 30).requireStepUp(300)).toBe(SESSION); // within the 30 s skew
  });

  it("still requires a session at AAL2 first", async () => {
    expect(await reason(guards(null, 1_000_000).requireStepUp(300))).toBe("401 no_session");
    expect(await reason(guards({ ...SESSION, aal: "aal1" }, 1_000_000).requireStepUp(300))).toBe("403 mfa_required");
  });

  it("refuses nonsense windows", async () => {
    for (const w of [0, 10, 3601, 1.5, Number.NaN]) expect(await reason(guards(SESSION, 1_000_000).requireStepUp(w))).toBe("403 forbidden");
  });
});

describe("requireStepUp: the Teams window (T-288, D-67)", () => {
  const guards = (nowSeconds: number) => createGuards(async () => SESSION, { getLaneClient: vi.fn() }, () => nowSeconds * 1000);
  const TEAMS = { window: "teams" } as const;
  const refused = async (p: Promise<unknown>) => (await reason(p)) === "403 forbidden";

  it("accepts 300, 3,600, 28,800 and 43,200 and refuses 43,201 (and anything below 300, or not a whole number) for the Teams window", async () => {
    for (const w of [300, 3600, 28800, 43200]) expect(await guards(1_000_000).requireStepUp(w, TEAMS)).toBe(SESSION);
    for (const w of [43201, 299, 30, 0, -1, 1.5, Number.NaN, Infinity]) expect(await refused(guards(1_000_000).requireStepUp(w, TEAMS))).toBe(true);
  });

  it("applies the window: a code 28,800 s old passes at 28,800, 28,801 s old needs a new code; 43,200 s old passes only at 43,200", async () => {
    expect(await guards(1_000_000 + 28800).requireStepUp(28800, TEAMS)).toBe(SESSION);
    expect(await reason(guards(1_000_000 + 28801).requireStepUp(28800, TEAMS))).toBe("403 step_up_required");
    expect(await guards(1_000_000 + 43200).requireStepUp(43200, TEAMS)).toBe(SESSION);
    expect(await reason(guards(1_000_000 + 43201).requireStepUp(43200, TEAMS))).toBe("403 step_up_required");
  });

  it("still requires AAL2 and a session first", async () => {
    expect(await reason(createGuards(async () => null, { getLaneClient: vi.fn() }, () => 1_000_000_000).requireStepUp(28800, TEAMS))).toBe("401 no_session");
    expect(await reason(createGuards(async () => ({ ...SESSION, aal: "aal1" }), { getLaneClient: vi.fn() }, () => 1_000_000_000).requireStepUp(28800, TEAMS))).toBe("403 mfa_required");
  });

  it("EVERY OTHER CALLER IS UNCHANGED: without the Teams window the bound is still 30 - 3,600 (email approvals 30 - 900, QuickBooks, the step-up probe); a Teams-size window is refused for them", async () => {
    for (const w of [30, 300, 900, 3600]) expect(await guards(1_000_000).requireStepUp(w)).toBe(SESSION);
    for (const w of [3601, 28800, 43200, 43201, 29, 0, 1.5, Number.NaN]) expect(await refused(guards(1_000_000).requireStepUp(w))).toBe(true);
    // an options object that does not name the Teams window changes nothing
    expect(await refused(guards(1_000_000).requireStepUp(28800, {}))).toBe(true);
    expect(await refused(guards(1_000_000).requireStepUp(28800, { window: "other" } as never))).toBe(true);
    // the email window keeps its age rule exactly: 900 s passes at 900 s old, fails at 901
    expect(await guards(1_000_000 + 900).requireStepUp(900)).toBe(SESSION);
    expect(await reason(guards(1_000_000 + 901).requireStepUp(900))).toBe("403 step_up_required");
  });
});

describe("totpVerifiedAt", () => {
  it("takes the latest TOTP timestamp from the detailed amr form", () => {
    expect(totpVerifiedAt([{ method: "otp", timestamp: 5 }, { method: "totp", timestamp: 10 }, { method: "mfa/totp", timestamp: 20 }])).toBe(20);
  });

  it("is null for the string form, other methods, bad timestamps and non-arrays", () => {
    expect(totpVerifiedAt(["totp", "otp"])).toBeNull();
    expect(totpVerifiedAt([{ method: "otp", timestamp: 5 }])).toBeNull();
    expect(totpVerifiedAt([{ method: "totp", timestamp: "10" }, { method: "totp", timestamp: Number.POSITIVE_INFINITY }])).toBeNull();
    expect(totpVerifiedAt(undefined)).toBeNull();
    expect(totpVerifiedAt({ method: "totp", timestamp: 1 })).toBeNull();
  });
});

describe("listLanes", () => {
  const getLaneClient = vi.fn();

  it("passes the verified session to the router and returns its lanes", async () => {
    const lanes = [{ laneId: "PKG", name: "Pub K Group", dataPlane: "core" as const }];
    const listLanes = vi.fn(async () => lanes);
    expect(await createGuards(async () => SESSION, { getLaneClient, listLanes }).listLanes()).toEqual(lanes);
    expect(listLanes).toHaveBeenCalledWith(SESSION);
  });

  it("never asks the router without a session or at AAL1", async () => {
    const listLanes = vi.fn();
    expect(await reason(createGuards(async () => null, { getLaneClient, listLanes }).listLanes())).toBe("401 no_session");
    expect(await reason(createGuards(async () => ({ ...SESSION, aal: "aal1" }), { getLaneClient, listLanes }).listLanes())).toBe("403 mfa_required");
    expect(listLanes).not.toHaveBeenCalled();
  });

  it("maps a lane refusal to 403 and lets outages propagate", async () => {
    const refused = vi.fn(async () => Promise.reject(new LaneAccessError("not_allowed")));
    expect(await reason(createGuards(async () => SESSION, { getLaneClient, listLanes: refused }).listLanes())).toBe("403 forbidden");
    const down = vi.fn(async () => Promise.reject(new Error("lane list unavailable")));
    expect(await reason(createGuards(async () => SESSION, { getLaneClient, listLanes: down }).listLanes())).toBe("Error: lane list unavailable");
  });
});

describe("laneSegment and laneVerdict (lane in the URL)", () => {
  it("takes the first path segment as the lane, except for the non-lane paths", () => {
    expect(laneSegment("/PKG")).toBe("PKG");
    expect(laneSegment("/PKG/finance")).toBe("PKG");
    expect(laneSegment("/apk/x")).toBe("apk"); // not canonical: kept so requireLane refuses it (404)
    expect(laneSegment("/%50KG")).toBe("%50KG"); // non-canonical encoding: kept and refused
    expect(laneSegment("/%E0%A4%A")).toBe("%E0%A4%A"); // malformed encoding: fail closed
    expect(laneSegment("/PKG;--")).toBe("PKG;--"); // not canonical: refused
    for (const p of ["/robots.txt", "/sitemap.xml", "/.well-known/x", "/manifest.webmanifest", "/PKG.txt", "/%2Ewell-known/x"]) expect(laneSegment(p)).toBeNull();
    for (const p of ["/", "", "/sign-in", "/sign-in/verify", "/mfa", "/auth/confirm", "/api/lanes/PKG"]) expect(laneSegment(p)).toBeNull();
  });

  it("T-306: the reserved segment `group` is not a lane (the proxy does no lane check for it), and can never be a lane code", () => {
    expect(laneSegment("/group")).toBeNull();
    expect(laneSegment("/group/more")).toBeNull();
    expect(laneSegment("/group/")).toBeNull();
    expect(LANE_ID.test("group")).toBe(false);
    expect(laneSegment("/GROUP")).toBe("GROUP"); // upper case is lane-shaped: refused by the lane check (404), no clash
  });

  it("denies only a definite refusal; everything else is left to the page", async () => {
    const guard = (impl: () => Promise<unknown>) => ({ requireLane: impl as never });
    expect(await laneVerdict(guard(async () => ({})), "PKG")).toBe("allowed");
    expect(await laneVerdict(guard(() => Promise.reject(new AuthError("forbidden"))), "APK")).toBe("denied");
    expect(await laneVerdict(guard(() => Promise.reject(new AuthError("no_session"))), "PKG")).toBe("unknown");
    expect(await laneVerdict(guard(() => Promise.reject(new AuthError("mfa_required"))), "PKG")).toBe("unknown");
    expect(await laneVerdict(guard(() => Promise.reject(new Error("outage"))), "PKG")).toBe("unknown");
  });
});
