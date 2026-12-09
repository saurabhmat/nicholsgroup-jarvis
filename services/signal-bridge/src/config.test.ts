import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ConfigError, childEnv, loadConfig } from "./config";

const hex = (): string => randomBytes(32).toString("hex");
const base = (): Record<string, string> => ({ PORT: "8080", SIGNAL_LANES: "PKG,NC", SIGNAL_BRIDGE_ID: "bridge-1", PORTAL_ORIGIN: "https://portal.example.test", SIGNAL_LANE_PKG_TO_BRIDGE: hex(), SIGNAL_LANE_PKG_FROM_BRIDGE: hex(), SIGNAL_LANE_NC_TO_BRIDGE: hex(), SIGNAL_LANE_NC_FROM_BRIDGE: hex() });

function failure(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) return e;
    throw e;
  }
  throw new Error("expected a ConfigError");
}

describe("loadConfig (spec 4.3)", () => {
  it("reads two companies with both secrets each", () => {
    const env = base();
    const c = loadConfig(env);
    expect([...c.lanes.keys()]).toEqual(["PKG", "NC"]);
    expect(c.lanes.get("NC")?.fromBridge).toBe(env["SIGNAL_LANE_NC_FROM_BRIDGE"]);
    expect(c.port).toBe(8080);
    expect(c.portalOrigin).toBe("https://portal.example.test");
  });

  it("an empty or missing SIGNAL_LANES is valid and serves no company", () => {
    expect(loadConfig({ PORT: "1" }).lanes.size).toBe(0);
    expect(loadConfig({ PORT: "1", SIGNAL_LANES: "  " }).lanes.size).toBe(0);
  });

  it("a missing secret of a listed company names that variable, in one line, with no value", () => {
    const env = base();
    delete env["SIGNAL_LANE_NC_FROM_BRIDGE"];
    const e = failure(env);
    expect(e.variable).toBe("SIGNAL_LANE_NC_FROM_BRIDGE");
    expect(e.message).toBe("config: SIGNAL_LANE_NC_FROM_BRIDGE is missing");
    expect(e.message).not.toContain(env["SIGNAL_LANE_NC_TO_BRIDGE"] ?? "x");
  });

  it("each variable can be missing or malformed, and the error never holds a value", () => {
    const canary = "CANARYVALUE-not-a-valid-one";
    const cases: [string, string | undefined, string][] = [
      ["PORT", undefined, "missing"],
      ["PORT", "0", "malformed"],
      ["PORT", "70000", "malformed"],
      ["PORT", canary, "malformed"],
      ["SIGNAL_LANES", `PKG,${canary}`, "malformed"],
      ["SIGNAL_LANES", "PKG,PKG", "malformed"],
      ["SIGNAL_LANES", "PKG,,NC", "malformed"],
      ["SIGNAL_LANES", "pkg", "malformed"],
      ["SIGNAL_BRIDGE_ID", undefined, "missing"],
      ["SIGNAL_BRIDGE_ID", "Bad Id", "malformed"],
      ["PORTAL_ORIGIN", undefined, "missing"],
      ["PORTAL_ORIGIN", "http://portal.example.test", "malformed"],
      ["PORTAL_ORIGIN", "https://portal.example.test/path", "malformed"],
      ["PORTAL_ORIGIN", "https://user:pw@portal.example.test", "malformed"],
      ["PORTAL_ORIGIN", canary, "malformed"],
      ["SIGNAL_LANE_PKG_TO_BRIDGE", undefined, "missing"],
      ["SIGNAL_LANE_PKG_TO_BRIDGE", "short", "malformed"],
      ["SIGNAL_LANE_PKG_TO_BRIDGE", `${canary}!`, "malformed"],
      ["SIGNAL_LANE_PKG_FROM_BRIDGE", undefined, "missing"],
      ["SIGNAL_LANE_NC_FROM_BRIDGE", "x".repeat(10), "malformed"],
    ];
    for (const [name, value, problem] of cases) {
      const env: Record<string, string | undefined> = base();
      env[name] = value;
      const e = failure(env);
      expect([e.variable, e.problem], `${name}=${String(value)}`).toEqual([name, problem]);
      expect(e.message).not.toContain(canary);
      expect(e.message).not.toContain(String(value ?? "\u0000"));
      expect(e.message.split("\n")).toHaveLength(1);
    }
  });

  it("the two secrets of a company must differ", () => {
    const env = base();
    env["SIGNAL_LANE_PKG_FROM_BRIDGE"] = env["SIGNAL_LANE_PKG_TO_BRIDGE"] ?? "";
    expect(failure(env).variable).toBe("SIGNAL_LANE_PKG_FROM_BRIDGE");
  });

  it("accepts a secret of 43 base64url characters (what signal-wire's generateSecret makes)", () => {
    const env = base();
    env["SIGNAL_LANE_PKG_TO_BRIDGE"] = randomBytes(32).toString("base64url");
    expect(loadConfig(env).lanes.size).toBe(2);
  });

  it("signal-cli gets no relay secret in its environment", () => {
    const env: Record<string, string> = { ...base(), PATH: "/usr/bin", JAVA_HOME: "/jdk", SOMETHING_ELSE: "x" };
    const child = childEnv(env);
    expect(Object.keys(child).sort()).toEqual(["JAVA_HOME", "PATH"]);
    expect(JSON.stringify(child)).not.toContain(env["SIGNAL_LANE_PKG_TO_BRIDGE"] ?? "?");
  });
});
