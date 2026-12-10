// T-403 (D-129): a company's own Microsoft apps. Which app a call uses (own app, no own app, own app without a secret), that nothing falls back to the portal's app, that the code exchange,
// the id_token audience, the token refresh and the consent link use the company's app, and that the secret never reaches a log, an error, an audit row or an answer. Synthetic values only (rule 10).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaneId } from "@nichols/core";
import { isConnectorError } from "../contract/errors";
import { RateLimiter } from "../http/rate-limit";
import { createMicrosoftHarness, HARNESS_REDIRECT, TENANT_A } from "../testing/microsoft-harness";
import { useMockServer } from "../testing/msw/index";
import { createFakeMicrosoft, FAKE_GRAPH_CLIENT_ID, FAKE_GRAPH_CLIENT_SECRET } from "../testing/msw/microsoft/handlers";
import { SecretValue } from "../vault/secret";
import {
  createAppResolver,
  createMicrosoftAppSecretReader,
  isAppSecretShape,
  microsoftAppSecretsStatus,
  OWN_APP_NO_SECRET_MESSAGE,
  storeMicrosoftAppSecret,
  type MicrosoftAppKind,
} from "./app";
import { buildAdminConsentUrl, createMicrosoftConnectInfo } from "./consent";

const OWN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWN_SECRET = "fake-secret-1";
const PORTAL_REDIRECT = "https://portal.example.test/api/connect/microsoft/callback";
const portal = () => ({ clientId: FAKE_GRAPH_CLIENT_ID, clientSecret: new SecretValue(FAKE_GRAPH_CLIENT_SECRET), redirectUri: PORTAL_REDIRECT });

async function errorOf(p: Promise<unknown>): Promise<{ kind: string; message: string } | null> {
  try {
    await p;
  } catch (e) {
    return isConnectorError(e) ? { kind: e.info.kind, message: e.info.message } : { kind: "other", message: String(e) };
  }
  return null;
}

describe("the resolver: which app a company is served with", () => {
  const make = (own: Record<string, string | undefined>, secrets: Record<string, string | null>, kind: MicrosoftAppKind = "microsoft") => {
    const secret = vi.fn(async (laneId: LaneId, k: MicrosoftAppKind) => (secrets[`${laneId}:${k}`] ? new SecretValue(secrets[`${laneId}:${k}`] as string) : null));
    const portalFn = vi.fn(portal);
    return { secret, portalFn, resolve: createAppResolver({ kind, appClientId: async (l) => own[l], secret, portal: portalFn }) };
  };

  it("a company without its own app gets the portal's app, and the Vault is not asked (no change for Pub K Group and Nichols Capital)", async () => {
    const { resolve, secret } = make({ PKG: undefined }, {});
    const app = await resolve("PKG");
    expect(app.clientId).toBe(FAKE_GRAPH_CLIENT_ID);
    expect(app.clientSecret.reveal()).toBe(FAKE_GRAPH_CLIENT_SECRET);
    expect(app.redirectUri).toBe(PORTAL_REDIRECT);
    expect(secret).not.toHaveBeenCalled();
  });

  it("a company with its own app gets that Application ID and ITS secret from the Vault; the redirect address stays the portal's", async () => {
    const { resolve, secret } = make({ NL: OWN_ID }, { "NL:microsoft": OWN_SECRET });
    const app = await resolve("NL");
    expect(app.clientId).toBe(OWN_ID);
    expect(app.clientSecret.reveal()).toBe(OWN_SECRET);
    expect(app.redirectUri).toBe(PORTAL_REDIRECT);
    expect(secret).toHaveBeenCalledWith("NL", "microsoft");
  });

  it("the Teams resolver asks for the teams secret, never the mail one", async () => {
    const { resolve, secret } = make({ NL: OWN_ID }, { "NL:microsoft": "fake-mail-secret", "NL:teams": "fake-teams-secret" }, "teams");
    expect((await resolve("NL")).clientSecret.reveal()).toBe("fake-teams-secret");
    expect(secret).toHaveBeenCalledWith("NL", "teams");
  });

  it("an own app without a stored secret refuses with the one fixed sentence and never uses the portal's secret", async () => {
    const { resolve, portalFn } = make({ NL: OWN_ID }, { "PKG:microsoft": "fake-other-company" });
    const e = await errorOf(resolve("NL"));
    expect(e).toEqual({ kind: "connection_unavailable", message: OWN_APP_NO_SECRET_MESSAGE });
    expect(OWN_APP_NO_SECRET_MESSAGE).toBe("This company's Microsoft app has no secret yet. An administrator enters it in Settings.");
    expect(portalFn).not.toHaveBeenCalled(); // not even read
  });

  it("the secret is read for the company asked about only: another company's secret is never returned", async () => {
    const { resolve } = make({ NL: OWN_ID, NC: OWN_ID }, { "NC:microsoft": "fake-secret-of-nc" });
    expect((await errorOf(resolve("NL")))?.message).toBe(OWN_APP_NO_SECRET_MESSAGE);
    expect((await resolve("NC")).clientSecret.reveal()).toBe("fake-secret-of-nc");
  });

  it("a settings read that fails, or a Vault read that fails, refuses: it is never read as 'no own app'", async () => {
    const portalFn = vi.fn(portal);
    const settingsDown = createAppResolver({ kind: "microsoft", appClientId: async () => Promise.reject(new Error("db down")), secret: async () => null, portal: portalFn });
    await expect(settingsDown("NL")).rejects.toThrow();
    const vaultDown = createAppResolver({ kind: "microsoft", appClientId: async () => OWN_ID, secret: async () => Promise.reject(new Error("vault down")), portal: portalFn });
    await expect(vaultDown("NL")).rejects.toThrow();
    expect(portalFn).not.toHaveBeenCalled();
  });

  it("an Application ID that is not a lower-case UUID refuses; a bad lane is refused before anything is read", async () => {
    const { resolve, secret } = make({ NL: "not-a-uuid" }, { "NL:microsoft": OWN_SECRET });
    expect((await errorOf(resolve("NL")))?.kind).toBe("connection_unavailable");
    expect((await errorOf(resolve("nl" as LaneId)))?.kind).toBe("invalid_input");
    expect(secret).not.toHaveBeenCalled();
  });

  it("the secret prints as [redacted]", async () => {
    const { resolve } = make({ NL: OWN_ID }, { "NL:microsoft": OWN_SECRET });
    const app = await resolve("NL");
    expect(`${app.clientSecret}`).not.toContain(OWN_SECRET);
    expect(JSON.stringify(app)).not.toContain(OWN_SECRET);
  });
});

describe("the Vault reader (service role, one function)", () => {
  const clientWith = (res: { data: unknown; error: { code?: string } | null }) => {
    const rpc = vi.fn(async () => res);
    const clientFor = vi.fn(async (_laneId: LaneId) => ({ schema: () => ({ rpc }) }) as never);
    return { rpc, clientFor, reader: createMicrosoftAppSecretReader(clientFor) };
  };

  it("asks core.microsoft_app_secret_read for this company and kind through the company's own job client", async () => {
    const { rpc, clientFor, reader } = clientWith({ data: OWN_SECRET, error: null });
    expect((await reader.read("NL", "teams"))?.reveal()).toBe(OWN_SECRET);
    expect(clientFor).toHaveBeenCalledWith("NL");
    expect(rpc).toHaveBeenCalledWith("microsoft_app_secret_read", { p_lane: "NL", p_kind: "teams" });
  });
  it("none stored is null", async () => {
    expect(await clientWith({ data: null, error: null }).reader.read("NL", "microsoft")).toBeNull();
  });
  it("a database error says nothing of the database; a value of the wrong shape is refused, and neither echoes the value", async () => {
    const down = await errorOf(clientWith({ data: null, error: { code: "XX000" } }).reader.read("NL", "microsoft"));
    expect(down).toEqual({ kind: "transient", message: "The company's Microsoft app secret could not be read" });
    const odd = await errorOf(clientWith({ data: "has a space", error: null }).reader.read("NL", "microsoft"));
    expect(odd?.kind).toBe("provider_error");
    expect(JSON.stringify(odd)).not.toContain("has a space");
    expect((await errorOf(clientWith({ data: { x: 1 }, error: null }).reader.read("NL", "microsoft")))?.kind).toBe("provider_error");
  });
  it("a bad lane or kind never reaches the database", async () => {
    const { rpc, reader } = clientWith({ data: OWN_SECRET, error: null });
    expect((await errorOf(reader.read("nl" as LaneId, "microsoft")))?.kind).toBe("invalid_input");
    expect((await errorOf(reader.read("NL", "mail" as MicrosoftAppKind)))?.kind).toBe("invalid_input");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("store and status (the signed-in person's own client)", () => {
  const dbWith = (res: { data: unknown; error: { code?: string } | null }) => {
    const rpc = vi.fn(async () => res);
    return { rpc, db: { schema: () => ({ rpc }) } as never };
  };

  it("the value shape: 1 to 256 characters, no space, no control character", () => {
    expect(isAppSecretShape("fake-secret-1")).toBe(true);
    expect(isAppSecretShape("a".repeat(256))).toBe(true);
    for (const v of ["", " ", "a b", " lead", "trail ", "a\tb", "a\nb", "a".repeat(257), 12, null, undefined]) expect(isAppSecretShape(v), String(v)).toBe(false);
  });
  it("a wrong-looking value is refused before the database is called, without echoing it", async () => {
    const { db, rpc } = dbWith({ data: null, error: null });
    for (const v of ["", "has space", "a".repeat(257)]) {
      const e = await errorOf(storeMicrosoftAppSecret(db, "NL", "microsoft", v));
      expect(e).toEqual({ kind: "invalid_input", message: "The Microsoft app secret does not look right" });
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it("passes the value to the store function as a bind parameter and returns nothing", async () => {
    const { db, rpc } = dbWith({ data: null, error: null });
    await expect(storeMicrosoftAppSecret(db, "NL", "teams", OWN_SECRET)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith("microsoft_app_secret_store", { p_lane: "NL", p_kind: "teams", p_secret: OWN_SECRET });
  });
  it("database refusals become fixed messages that hold neither the value nor the database's text", async () => {
    for (const [code, kind] of [["42501", "forbidden"], ["22023", "invalid_input"], ["XX000", "transient"]] as const) {
      const e = await errorOf(storeMicrosoftAppSecret(dbWith({ data: null, error: { code } }).db, "NL", "microsoft", OWN_SECRET));
      expect(e?.kind).toBe(kind);
      expect(JSON.stringify(e)).not.toContain(OWN_SECRET);
    }
  });
  it("status: both kinds, when it was set, never a value", async () => {
    const { db } = dbWith({ data: [{ kind: "microsoft", is_set: true, set_at: "2026-12-10T10:00:00Z" }, { kind: "teams", is_set: false, set_at: null }], error: null });
    expect(await microsoftAppSecretsStatus(db, "NL")).toEqual({ microsoft: { isSet: true, setAt: "2026-12-10T10:00:00Z" }, teams: { isSet: false, setAt: null } });
    // a row that carries anything else (a value column) is refused
    const bad = dbWith({ data: [{ kind: "microsoft", is_set: true, set_at: null, secret: OWN_SECRET }], error: null });
    expect((await errorOf(microsoftAppSecretsStatus(bad.db, "NL")))?.kind).toBe("provider_error");
  });
});

describe("a company's own app through the connect and the refresh", () => {
  const server = useMockServer();
  afterEach(() => RateLimiter.resetForTests());
  const EXEC = "exec@alpha.example.test";
  const secrets: Record<string, string | null> = { "PKG:microsoft": null, "NL:microsoft": OWN_SECRET };
  const own: Record<string, string | undefined> = { NL: OWN_ID };
  const mkHarness = () => {
    const fake = createFakeMicrosoft({ clientId: OWN_ID, clientSecret: OWN_SECRET });
    server.use(...fake.handlers);
    const resolve = createAppResolver({
      kind: "microsoft",
      appClientId: async (l) => own[l],
      secret: async (l, k) => (secrets[`${l}:${k}`] ? new SecretValue(secrets[`${l}:${k}`] as string) : null),
      portal: () => ({ clientId: FAKE_GRAPH_CLIENT_ID, clientSecret: new SecretValue(FAKE_GRAPH_CLIENT_SECRET), redirectUri: HARNESS_REDIRECT }),
    });
    const lane = { providers: ["microsoft"] as never, microsoft: { tenantIds: [TENANT_A] }, domains: ["alpha.example.test"] };
    const h = createMicrosoftHarness({ fake, lanes: { NL: lane, PKG: lane }, app: resolve });
    return { fake, h };
  };

  it("the sign-in address and the code exchange use the company's Application ID and secret, and the id_token audience is that app", async () => {
    const { fake, h } = mkHarness();
    const url = await h.flow.start("microsoft", "NL", h.as("00000000-0000-4000-8000-0000000b0066"));
    expect(new URL(url).searchParams.get("client_id")).toBe(OWN_ID);
    expect(new URL(url).pathname.split("/")[1]).toBe(TENANT_A); // single tenant: the company's one tenant id, never common or organizations
    const r = await h.connectViaCallback("NL", { address: EXEC });
    expect(r.result).toMatchObject({ ok: true });
    const exchange = fake.state.tokenRequests.at(-1);
    expect(exchange?.fields.client_id).toBe(OWN_ID);
    expect(exchange?.fields.client_secret).toBe(OWN_SECRET);
    expect(exchange?.tenant).toBe(TENANT_A);
  });

  it("an id_token whose audience is the portal's app (not the company's) is refused", async () => {
    const { h } = mkHarness();
    const r = await h.connectViaCallback("NL", { address: EXEC, idToken: { aud: FAKE_GRAPH_CLIENT_ID } });
    expect(r.result).toMatchObject({ ok: false });
  });

  it("the token refresh uses the company's own app and secret", async () => {
    const { fake, h } = mkHarness();
    const c = h.connect("NL", EXEC);
    const g = await h.guard("NL", c.conn);
    h.expireStoredAccess(c.conn.id);
    await h.tokens.accessToken("NL", g);
    const req = fake.state.tokenRequests.at(-1);
    expect(req?.fields.grant_type).toBe("refresh_token");
    expect(req?.fields.client_id).toBe(OWN_ID);
    expect(req?.fields.client_secret).toBe(OWN_SECRET);
  });

  it("a company whose own app has no secret refuses to connect or refresh with the fixed sentence, and the portal's app is never tried", async () => {
    const { fake, h } = mkHarness();
    own.PKG = OWN_ID; // PKG names an app, with no secret stored
    try {
      const start = await errorOf(h.flow.start("microsoft", "PKG", h.as("00000000-0000-4000-8000-0000000b0066")));
      expect(start).toEqual({ kind: "connection_unavailable", message: OWN_APP_NO_SECRET_MESSAGE }); // refused at the start: no redirect to Microsoft is built
      expect(fake.state.tokenRequests).toEqual([]); // nothing went to Microsoft
      const c = h.connect("PKG", EXEC);
      const g = await h.guard("PKG", c.conn);
      h.expireStoredAccess(c.conn.id);
      expect(await errorOf(h.tokens.accessToken("PKG", g))).toEqual({ kind: "connection_unavailable", message: OWN_APP_NO_SECRET_MESSAGE });
      expect(fake.state.tokenRequests).toEqual([]);
    } finally {
      delete own.PKG;
    }
  });

  it("no secret in the logs, audit rows, results or the error log of any of the above", async () => {
    const { h } = mkHarness();
    const r = await h.connectViaCallback("NL", { address: EXEC });
    const c = h.connect("NL", "second@alpha.example.test");
    const g = await h.guard("NL", c.conn);
    h.expireStoredAccess(c.conn.id);
    await h.tokens.accessToken("NL", g);
    const surfaces = JSON.stringify({ r: r.result, logs: h.logs, audits: h.audits, apiErrors: h.apiErrors, reconnects: h.reconnects });
    expect(surfaces).not.toContain(OWN_SECRET);
  });
});

describe("the admin consent link of a company's own app", () => {
  const info = createMicrosoftConnectInfo({
    client: (s) => ({ clientId: s.appClientId ?? FAKE_GRAPH_CLIENT_ID, redirectUri: PORTAL_REDIRECT }),
    scopesFor: async () => ["openid", "offline_access", "User.Read", "Mail.Read", "Calendars.Read"],
  });
  it("names the company's Application ID and its one tenant (no secret needed); without an own app it names the portal's", async () => {
    const own = await info("NL", { cloud: "commercial", tenantIds: [TENANT_A], appClientId: OWN_ID });
    const u = new URL(own.url ?? "");
    expect(u.searchParams.get("client_id")).toBe(OWN_ID);
    expect(u.pathname).toBe(`/${TENANT_A}/v2.0/adminconsent`);
    const none = await info("PKG", { cloud: "commercial", tenantIds: [TENANT_A] });
    expect(new URL(none.url ?? "").searchParams.get("client_id")).toBe(FAKE_GRAPH_CLIENT_ID);
    expect(buildAdminConsentUrl({ clientId: OWN_ID, redirectUri: PORTAL_REDIRECT, cloud: "commercial", tenantIds: [TENANT_A], scopes: ["Mail.Read"], laneId: "NL" })).toContain(OWN_ID);
  });
});
