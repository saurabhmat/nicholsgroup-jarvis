// T-403 (D-129): a company's own Teams Entra app, through the Teams connect and refresh. The resolver itself is tested in microsoft/own-app.test.ts; here: the Teams flow uses the company's own
// Application ID and Teams secret (never the mail app's), the id_token audience is that app, a missing secret refuses with the fixed sentence, and the portal's Teams app still serves a company with none.
import { afterEach, describe, expect, it } from "vitest";
import { isConnectorError } from "../contract/errors";
import { RateLimiter } from "../http/rate-limit";
import { createAppResolver, OWN_APP_NO_SECRET_MESSAGE } from "../microsoft/app";
import { useMockServer } from "../testing/msw/index";
import { createFakeTeams, FAKE_TEAMS_CLIENT_ID, FAKE_TEAMS_CLIENT_SECRET } from "../testing/msw/teams/handlers";
import { createTeamsHarness, TEAMS_CONNECT_USER, TEAMS_HARNESS_REDIRECT } from "../testing/teams-harness";
import { SecretValue } from "../vault/secret";

const server = useMockServer();
afterEach(() => RateLimiter.resetForTests());

const OWN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OWN_SECRET = "fake-teams-secret-1";
const MAIL_SECRET = "fake-mail-secret-1";
const PERSON = "person@teams.example.test";

function setup(own: Record<string, string | undefined>, secrets: Record<string, string | null>) {
  const fake = createFakeTeams({ clientId: OWN_ID, clientSecret: OWN_SECRET });
  server.use(...fake.handlers);
  const app = createAppResolver({
    kind: "teams",
    appClientId: async (l) => own[l],
    secret: async (l, k) => (secrets[`${l}:${k}`] ? new SecretValue(secrets[`${l}:${k}`] as string) : null),
    portal: () => ({ clientId: FAKE_TEAMS_CLIENT_ID, clientSecret: new SecretValue(FAKE_TEAMS_CLIENT_SECRET), redirectUri: TEAMS_HARNESS_REDIRECT }),
  });
  const h = createTeamsHarness({ fake, lanes: { NL: { teams: {}, mailProviders: ["microsoft"] }, PKG: { teams: {}, mailProviders: ["google"] } }, app });
  return { fake, h };
}

describe("a company's own Teams app", () => {
  it("the sign-in address and the code exchange use the company's Application ID and the TEAMS secret (not the mail one); the id_token audience is that app", async () => {
    const { fake, h } = setup({ NL: OWN_ID }, { "NL:teams": OWN_SECRET, "NL:microsoft": MAIL_SECRET });
    const url = await h.flow.start("teams", "NL", h.as(TEAMS_CONNECT_USER));
    expect(new URL(url).searchParams.get("client_id")).toBe(OWN_ID);
    const r = await h.connectViaCallback("NL", { upn: PERSON });
    expect(r.result).toMatchObject({ ok: true });
    const exchange = fake.state.tokenRequests.at(-1);
    expect(exchange?.fields).toMatchObject({ client_id: OWN_ID, client_secret: OWN_SECRET });
    expect(JSON.stringify({ logs: h.logs, audits: h.audits, result: r.result })).not.toContain(OWN_SECRET);
    expect(JSON.stringify({ logs: h.logs, audits: h.audits })).not.toContain(MAIL_SECRET);
  });

  it("an id_token for the portal's Teams app (not the company's) is refused", async () => {
    const { h } = setup({ NL: OWN_ID }, { "NL:teams": OWN_SECRET });
    const r = await h.connectViaCallback("NL", { upn: PERSON, idToken: { aud: FAKE_TEAMS_CLIENT_ID } });
    expect(r.result).toMatchObject({ ok: false });
  });

  it("the refresh uses the company's own app and secret", async () => {
    const { fake, h } = setup({ NL: OWN_ID }, { "NL:teams": OWN_SECRET });
    const { conn } = h.connect("NL", PERSON, { storedAccessExpired: true });
    const g = await h.guard("NL", conn);
    await h.tokens.accessToken("NL", g);
    expect(fake.state.tokenRequests.at(-1)?.fields).toMatchObject({ grant_type: "refresh_token", client_id: OWN_ID, client_secret: OWN_SECRET });
  });

  it("an own app without a Teams secret (even with a mail secret stored) refuses with the fixed sentence at the start and at the refresh; nothing goes to Microsoft", async () => {
    const { fake, h } = setup({ NL: OWN_ID }, { "NL:microsoft": MAIL_SECRET });
    const said = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        return isConnectorError(e) ? e.info.message : "other";
      }
      return "no error";
    };
    expect(await said(h.flow.start("teams", "NL", h.as(TEAMS_CONNECT_USER)))).toBe(OWN_APP_NO_SECRET_MESSAGE);
    const { conn } = h.connect("NL", PERSON, { storedAccessExpired: true });
    const g = await h.guard("NL", conn);
    expect(await said(h.tokens.accessToken("NL", g))).toBe(OWN_APP_NO_SECRET_MESSAGE);
    expect(fake.state.tokenRequests).toEqual([]);
  });

  it("a company that names no own app keeps the portal's Teams app (no change); the Vault is not asked", async () => {
    const fake = createFakeTeams();
    server.use(...fake.handlers);
    let asked = 0;
    const app = createAppResolver({
      kind: "teams",
      appClientId: async () => undefined,
      secret: async () => {
        asked += 1;
        return null;
      },
      portal: () => ({ clientId: FAKE_TEAMS_CLIENT_ID, clientSecret: new SecretValue(FAKE_TEAMS_CLIENT_SECRET), redirectUri: TEAMS_HARNESS_REDIRECT }),
    });
    const h = createTeamsHarness({ fake, lanes: { PKG: { teams: {}, mailProviders: ["google"] } }, app });
    const r = await h.connectViaCallback("PKG", { upn: PERSON });
    expect(r.result).toMatchObject({ ok: true });
    expect(fake.state.tokenRequests.at(-1)?.fields.client_id).toBe(FAKE_TEAMS_CLIENT_ID);
    expect(asked).toBe(0);
  });
});
