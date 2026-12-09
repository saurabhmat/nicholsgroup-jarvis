// The relay's settings come only from the environment variables of spec 4.3 (plus PORT). A missing or malformed one stops
// the relay at start with ONE line naming the variable, never its value. An empty `SIGNAL_LANES` is valid: the relay then
// serves no company (only /healthz answers; every /v1/* request is refused), which is the state between H-126 and H-129.
import { bridgeIdSchema } from "@nichols/signal-wire";

export class ConfigError extends Error {
  constructor(
    readonly variable: string,
    readonly problem: "missing" | "malformed",
  ) {
    super(`config: ${variable} is ${problem}`);
    this.name = "ConfigError";
  }
}

export type LaneSecrets = { toBridge: string; fromBridge: string };
export type Config = {
  lanes: ReadonlyMap<string, LaneSecrets>;
  /** null when no company is served and the variable is unset */
  bridgeId: string | null;
  portalOrigin: string | null;
  port: number;
};

const LANE_CODE = /^[A-Z][A-Z0-9_]{0,31}$/;
/** 32 random bytes as 64 hex characters (spec 4.3) or as 43 base64url characters (what `generateSecret` of signal-wire makes) */
const SECRET = /^[A-Za-z0-9_-]{43,128}$/;

type Env = Readonly<Record<string, string | undefined>>;

function read(env: Env, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v.trim() === "" ? undefined : v.trim();
}

export function loadConfig(env: Env): Config {
  const portRaw = read(env, "PORT");
  if (portRaw === undefined) throw new ConfigError("PORT", "missing");
  const port = /^[0-9]{1,5}$/.test(portRaw) ? Number(portRaw) : 0;
  if (port < 1 || port > 65_535) throw new ConfigError("PORT", "malformed");

  const lanesRaw = read(env, "SIGNAL_LANES");
  const codes: string[] = [];
  if (lanesRaw !== undefined) {
    for (const part of lanesRaw.split(",")) {
      const code = part.trim();
      if (!LANE_CODE.test(code) || codes.includes(code)) throw new ConfigError("SIGNAL_LANES", "malformed");
      codes.push(code);
    }
  }

  const bridgeIdRaw = read(env, "SIGNAL_BRIDGE_ID");
  if (bridgeIdRaw !== undefined && !bridgeIdSchema.safeParse(bridgeIdRaw).success) throw new ConfigError("SIGNAL_BRIDGE_ID", "malformed");
  const originRaw = read(env, "PORTAL_ORIGIN");
  let portalOrigin: string | null = null;
  if (originRaw !== undefined) {
    try {
      const u = new URL(originRaw);
      if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "" || u.pathname !== "/") throw new Error("shape");
      portalOrigin = u.origin;
    } catch {
      throw new ConfigError("PORTAL_ORIGIN", "malformed");
    }
  }

  const lanes = new Map<string, LaneSecrets>();
  if (codes.length > 0) {
    if (bridgeIdRaw === undefined) throw new ConfigError("SIGNAL_BRIDGE_ID", "missing");
    if (portalOrigin === null) throw new ConfigError("PORTAL_ORIGIN", "missing");
  }
  for (const code of codes) {
    const toName = `SIGNAL_LANE_${code}_TO_BRIDGE`;
    const fromName = `SIGNAL_LANE_${code}_FROM_BRIDGE`;
    const to = read(env, toName);
    if (to === undefined) throw new ConfigError(toName, "missing");
    if (!SECRET.test(to)) throw new ConfigError(toName, "malformed");
    const from = read(env, fromName);
    if (from === undefined) throw new ConfigError(fromName, "missing");
    if (!SECRET.test(from) || from === to) throw new ConfigError(fromName, "malformed");
    lanes.set(code, { toBridge: to, fromBridge: from });
  }
  return { lanes, bridgeId: bridgeIdRaw ?? null, portalOrigin, port };
}

/** The environment signal-cli gets: what a Java program needs, never the relay's secrets (spec 4.3). */
export function childEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "JAVA_HOME", "LANG", "TZ", "TMPDIR"]) {
    const v = env[name];
    if (v !== undefined) out[name] = v;
  }
  return out;
}
