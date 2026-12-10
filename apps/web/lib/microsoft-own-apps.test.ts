// The card "This company's Microsoft apps" and its action (T-403): who sees it (owner and admin_technical only, and only when the settings name an app), what it shows (the Application ID, stored or not,
// never a value), the step-up, the shape of the value, fixed sentences, and that the secret is never returned, logged or put in an error. Fakes only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { ConnectorError } from "@nichols/connectors";
import { createOwnAppActions, MICROSOFT_APP_TEXT, ownAppsSectionFor, type OwnAppActionDeps, type OwnAppsDeps } from "./microsoft-own-apps";

const SECRET = "fake-secret-CANARY-1";
const OWN_MAIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWN_TEAMS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const isShape = (v: unknown): v is string => typeof v === "string" && /^\S{1,256}$/.test(v);

function setup(over: { role?: boolean; stepUp?: boolean; named?: { microsoft: string | null; teams: string | null } | Error; status?: Error | Record<"microsoft" | "teams", { isSet: boolean; setAt: string | null }>; origin?: boolean; store?: OwnAppActionDeps["store"] } = {}) {
  const log = { stores: [] as unknown[], stepUps: 0, roles: [] as unknown[] };
  const client = { schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { config: { approvals: { step_up_max_age_s: 120 } } }, error: null }) }) }) }) }) };
  const g = {
    requireRole: async (_lane: unknown, roles: unknown) => {
      log.roles.push(roles);
      if (over.role === false) throw new AuthError("forbidden");
      return { client, session: { userId: "00000000-0000-4000-8000-0000000000aa" } } as never;
    },
    requireStepUp: async (n: number) => {
      log.stepUps += 1;
      expect(n).toBe(120); // the company's approvals window, no option
      if (over.stepUp === false) throw new AuthError("step_up_required");
      return {} as never;
    },
  };
  const apps = async () => {
    if (over.named instanceof Error) throw over.named;
    return over.named ?? { microsoft: OWN_MAIL, teams: OWN_TEAMS };
  };
  const status = async () => {
    if (over.status instanceof Error) throw over.status;
    return over.status ?? { microsoft: { isSet: true, setAt: "2026-12-10T15:00:00.000Z" }, teams: { isSet: false, setAt: null } };
  };
  const cardDeps: OwnAppsDeps = { guards: g, apps, status };
  const actionDeps: OwnAppActionDeps = {
    guards: async () => g,
    apps,
    isShape,
    store: over.store ?? (async (_c, laneId, kind, secret) => void log.stores.push({ laneId, kind, secretSeen: secret === SECRET })),
    sameOrigin: async () => over.origin !== false,
  };
  return { cardDeps, actions: createOwnAppActions(actionDeps), log };
}

afterEach(() => vi.restoreAllMocks());

describe("who sees the card", () => {
  it("owner or admin_technical, for a company whose settings name an app: one row per named app, with the Application ID and whether a secret is stored", async () => {
    const s = setup();
    const v = await ownAppsSectionFor("NL", s.cardDeps);
    expect(s.log.roles).toEqual([["owner", "admin_technical"]]);
    expect(v).toEqual({
      laneId: "NL",
      stepUpFresh: true,
      apps: [
        { kind: "microsoft", label: "Mail and calendar app", applicationId: OWN_MAIL, secretSetAt: "2026-12-10T15:00:00.000Z" },
        { kind: "teams", label: "Teams app", applicationId: OWN_TEAMS, secretSetAt: null },
      ],
    });
  });
  it("only the apps the settings name are listed", async () => {
    const v = await ownAppsSectionFor("NL", setup({ named: { microsoft: null, teams: OWN_TEAMS } }).cardDeps);
    expect(v?.apps.map((a) => a.kind)).toEqual(["teams"]);
  });
  it("nothing for a company that uses the portal's apps, for anyone but an administrator, and when the settings cannot be read", async () => {
    expect(await ownAppsSectionFor("PKG", setup({ named: { microsoft: null, teams: null } }).cardDeps)).toBeNull();
    expect(await ownAppsSectionFor("NL", setup({ role: false }).cardDeps)).toBeNull();
    expect(await ownAppsSectionFor("NL", setup({ named: new Error("db") }).cardDeps)).toBeNull();
  });
  it("an unreadable status is shown as unavailable, never as 'no secret'", async () => {
    const v = await ownAppsSectionFor("NL", setup({ status: new Error("down") }).cardDeps);
    expect(v?.unavailable).toBe(true);
    expect(v?.apps.every((a) => a.secretSetAt === null)).toBe(true);
  });
  it("a stale authenticator step-up is reported so the form is not offered", async () => {
    expect((await ownAppsSectionFor("NL", setup({ stepUp: false }).cardDeps))?.stepUpFresh).toBe(false);
  });
});

describe("the action", () => {
  it("stores the secret with a fresh step-up and never returns it", async () => {
    const s = setup();
    const r = await s.actions.save("NL", "teams", SECRET);
    expect(r).toEqual({ ok: true, code: "saved", message: MICROSOFT_APP_TEXT.saved });
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(s.log.stores).toEqual([{ laneId: "NL", kind: "teams", secretSeen: true }]);
    expect(s.log.stepUps).toBe(1);
  });
  it("cross-site requests, a bad lane id and a non-administrator are refused before anything runs", async () => {
    for (const s of [setup({ origin: false }), setup({ role: false })]) expect(await s.actions.save("NL", "microsoft", SECRET)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await setup().actions.save("nl", "microsoft", SECRET)).toMatchObject({ ok: false, code: "forbidden" });
  });
  it("a stale authenticator step-up refuses before the value is looked at or stored", async () => {
    const s = setup({ stepUp: false });
    const r = await s.actions.save("NL", "microsoft", SECRET);
    expect(r).toEqual({ ok: false, code: "step_up_required", message: MICROSOFT_APP_TEXT.step_up_required });
    expect(s.log.stores).toEqual([]);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
  it("a wrong-looking value (empty, spaces, over 256 characters, not a string) or an unknown kind is refused with a fixed sentence, and nothing is stored", async () => {
    const s = setup();
    for (const v of ["", "has space", " lead", "a".repeat(257), 5, null, undefined]) {
      const r = await s.actions.save("NL", "microsoft", v);
      expect(r, String(v)).toEqual({ ok: false, code: "invalid", message: MICROSOFT_APP_TEXT.invalid });
    }
    expect(await s.actions.save("NL", "mail", SECRET)).toMatchObject({ ok: false, code: "invalid" });
    expect((await s.actions.save("NL", "microsoft", "a".repeat(256))).ok).toBe(true); // control
    expect(s.log.stores).toHaveLength(1);
  });
  it("an app the settings do not name is refused", async () => {
    const s = setup({ named: { microsoft: OWN_MAIL, teams: null } });
    expect(await s.actions.save("NL", "teams", SECRET)).toMatchObject({ ok: false, code: "not_set_up" });
    expect(s.log.stores).toEqual([]);
  });
  it("a store that fails gives a fixed sentence; neither the secret nor the database's text reaches the answer or the log", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const text = `db said ${SECRET}`;
    for (const [e, code] of [[new ConnectorError({ kind: "forbidden", message: text }), "forbidden"], [new ConnectorError({ kind: "invalid_input", message: text }), "not_set_up"], [new ConnectorError({ kind: "transient", message: text }), "unavailable"], [new Error(text), "unavailable"]] as const) {
      const r = await setup({ store: async () => Promise.reject(e) }).actions.save("NL", "microsoft", SECRET);
      expect(r).toMatchObject({ ok: false, code });
      expect(JSON.stringify(r)).not.toContain(SECRET);
    }
    expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
  });
});
