// T-170 (security suite): listed in scripts/security-suite.json.
// POST /api/webhooks/signal (T-395): a static route beside the generic /api/webhooks/[provider] one, a thin wrapper over the Signal receiver in @nichols/connectors/webhooks. What is pinned here: the route exports
// only POST (no route segment config), the static segment exists so Next picks it over the generic one, the generic route does NOT serve "signal" (404: it is not a registry provider), and a request that is not
// signed by the bridge changes nothing and reads nothing (the database and the Vault are unreachable in this test: any read would fail, and the answers show none was attempted). Mocks only (rule 10).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const send = vi.fn();
const jobClient = vi.fn(async () => {
  throw new Error("no database in this test");
});
vi.mock("@nichols/core/lane-router", () => ({ getLaneJobClient: jobClient }));
vi.mock("@nichols/core/inngest", () => ({ sendLaneEvent: send, inngestAvailable: () => true }));
vi.mock("@nichols/core/env/server", () => ({
  getServerEnv: () => ({ APP_ENV: "local", ENABLED_LANES: ["AA"] }),
  requireConnectorEnv: () => {
    throw new Error("not configured");
  },
}));

const route: Record<string, unknown> = await import("../app/api/webhooks/signal/route");
const generic: Record<string, unknown> = await import("../app/api/webhooks/[provider]/route");
const POST = route.POST as (req: Request) => Promise<Response>;
const GENERIC = generic.POST as (req: Request, ctx: { params: Promise<{ provider: string }> }) => Promise<Response>;

describe("signal webhook route", () => {
  it("exports only POST: no route segment config and no GET", () => {
    expect(Object.keys(route).sort()).toEqual(["POST"]);
  });

  it("the static segment `signal` exists beside `[provider]` (Next picks the static one), and the generic pipeline has no `signal` provider", async () => {
    expect(existsSync(join(__dirname, "../app/api/webhooks/signal/route.ts"))).toBe(true);
    expect(existsSync(join(__dirname, "../app/api/webhooks/[provider]/route.ts"))).toBe(true);
    const res = await GENERIC(new Request("http://localhost/api/webhooks/signal", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }), { params: Promise.resolve({ provider: "signal" }) });
    expect(res.status).toBe(404);
  });

  it("an unsigned request is 401 before any database or Vault read, and nothing is queued", async () => {
    const res = await POST(new Request("http://localhost/api/webhooks/signal", { method: "POST", body: JSON.stringify({ events: [] }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "missing_header" });
    expect(jobClient).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("a signed-looking request for a company this deployment does not serve is 401 unknown_lane, with no database read", async () => {
    const res = await POST(
      new Request("http://localhost/api/webhooks/signal", {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json", "x-signal-signature": "0".repeat(64), "x-signal-lane": "ZZ", "x-signal-timestamp": String(Date.now()), "x-signal-nonce": "n".repeat(22) },
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unknown_lane" });
    expect(jobClient).not.toHaveBeenCalled();
  });

  it("a served company whose Vault cannot be read is 503 (the bridge retries), nothing queued", async () => {
    const res = await POST(
      new Request("http://localhost/api/webhooks/signal", {
        method: "POST",
        body: "{}",
        headers: { "content-type": "application/json", "x-signal-signature": "0".repeat(64), "x-signal-lane": "AA", "x-signal-timestamp": String(Date.now()), "x-signal-nonce": "n".repeat(22) },
      }),
    );
    expect(res.status).toBe(503);
    expect(send).not.toHaveBeenCalled();
  });

  it("a wrong content type is 415 and a GET is not exported", async () => {
    expect((await POST(new Request("http://localhost/api/webhooks/signal", { method: "POST", body: "{}", headers: { "content-type": "text/plain" } }))).status).toBe(415);
    expect(route.GET).toBeUndefined();
  });
});
