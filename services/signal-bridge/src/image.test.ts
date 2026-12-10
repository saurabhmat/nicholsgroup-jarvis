// Static tests of the image files (T-392): the Dockerfile, the platform settings file, signal-cli.version, the entry
// program and the runbook. No Docker is needed. The real build and start are in the PR note (a manual smoke test).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { signalCliArgs } from "./supervisor";

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));
const read = (rel: string): string => readFileSync(here(rel), "utf8");
const PKG = "../";
const REPO = "../../../";

const dockerfile = read(`${PKG}Dockerfile`);
const railway = JSON.parse(read(`${PKG}railway.json`)) as Record<string, unknown>;
const versionText = read(`${PKG}signal-cli.version`);
const entry = read(`${PKG}entrypoint.sh`);
const ignoreFile = read(`${PKG}Dockerfile.dockerignore`);
const readme = read(`${PKG}README.md`);
const runbook = read(`${REPO}docs/runbooks/signal-bridge.md`);
const fetchScript = read(`${PKG}scripts/fetch-signal-cli.mjs`);

const instructions = (text: string): string[] =>
  text
    .replace(/\\\n/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
const lines = instructions(dockerfile);
const stages = (() => {
  const out: string[][] = [];
  for (const l of lines) {
    if (/^FROM\s/i.test(l)) out.push([]);
    out[out.length - 1]?.push(l);
  }
  return out;
})();
const finalStage = stages[stages.length - 1] ?? [];

const versionFields = Object.fromEntries(
  versionText
    .split("\n")
    .filter((l) => l.trim() !== "" && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]),
) as Record<string, string>;

// the variables of spec 4.3
const RELAY_VARIABLES = ["SIGNAL_LANES", "SIGNAL_BRIDGE_ID", "PORTAL_ORIGIN", "PORT", "SIGNAL_LANE_"];

describe("signal-cli.version (the one source of the version, the checksum and the date)", () => {
  it("has a version, a 64-hex checksum, a release date the relay can read, and a file and url that agree", () => {
    expect(versionFields.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(versionFields.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(versionFields.released_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(versionFields.file).toBe(`signal-cli-${versionFields.version}.tar.gz`);
    expect(versionFields.url).toBe(`https://github.com/AsamK/signal-cli/releases/download/v${versionFields.version}/${versionFields.file}`);
    // the exact line shape app.ts reads
    expect(/^released_on\s*[:=]\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(versionText)?.[1]).toBe(versionFields.released_on);
    // the JVM build, never the experimental native one
    expect(versionFields.file).not.toMatch(/native/i);
  });

  it("is the only place the checksum is written: the Dockerfile reads it through the fetch script, which refuses a mismatch", () => {
    expect(dockerfile).not.toContain(versionFields.sha256 ?? "x");
    expect(dockerfile).toMatch(/node services\/signal-bridge\/scripts\/fetch-signal-cli\.mjs services\/signal-bridge\/signal-cli\.version /);
    expect(fetchScript).toContain('createHash("sha256")');
    expect(fetchScript).toMatch(/if \(got !== sha256\) throw/);
    // the file is written only after the check
    expect(fetchScript.indexOf("if (got !== sha256)")).toBeLessThan(fetchScript.indexOf("writeFileSync(out"));
    expect(fetchScript).toContain("https://github.com/AsamK/signal-cli/releases/download/");
  });

  it("the image puts the file where main.ts looks for it (../signal-cli.version from the bundle)", () => {
    expect(read("./main.ts")).toContain('new URL("../signal-cli.version", import.meta.url)');
    expect(finalStage.join("\n")).toMatch(/COPY services\/signal-bridge\/signal-cli\.version \/app\/signal-cli\.version/);
    expect(finalStage.join("\n")).toMatch(/COPY --from=build \/build\/out\/dist\/main\.mjs \/app\/dist\/main\.mjs/);
  });
});

describe("Dockerfile", () => {
  it("has two stages, both base images pinned by digest, and a Java runtime of 25 or later on a glibc base", () => {
    expect(stages).toHaveLength(2);
    const froms = lines.filter((l) => /^FROM\s/i.test(l));
    for (const f of froms) expect(f).toMatch(/@sha256:[0-9a-f]{64}( AS \w+)?$/);
    expect(froms[1]).toMatch(/^FROM eclipse-temurin:(2[5-9]|[3-9]\d)-jre@/);
    for (const f of froms) expect(f).not.toMatch(/alpine|musl/i);
    expect(froms[0]).toMatch(/^FROM node:22\.\d+\.\d+-bookworm-slim@/);
  });

  it("has no VOLUME, no ARG, no EXPOSE, no root user, no privilege-widening setting", () => {
    expect(lines.filter((l) => /^VOLUME\b/i.test(l))).toEqual([]);
    expect(lines.filter((l) => /^ARG\b/i.test(l))).toEqual([]); // Railway hands variables to the build; none is taken
    expect(lines.filter((l) => /^EXPOSE\b/i.test(l))).toEqual([]);
    expect(lines.filter((l) => /^USER\b/i.test(l))).toEqual([]); // the entry program drops the user, so a USER line would hide that
    expect(dockerfile).not.toMatch(/RAILWAY_RUN_UID/);
    expect(dockerfile).not.toMatch(/\bsudo\b|--privileged|setuid|chmod u\+s/);
  });

  it("names no variable of spec 4.3 anywhere (no ARG, no ENV, no default)", () => {
    for (const v of RELAY_VARIABLES) expect(lines.join("\n")).not.toContain(v); // comments may say "PORT"
    const envLines = lines.filter((l) => /^ENV\b/i.test(l));
    expect(envLines).toEqual(["ENV HOME=/tmp TMPDIR=/tmp NODE_ENV=production"]);
  });

  it("starts tini, then the entry program, then the relay, and nothing else", () => {
    expect(finalStage).toContain('ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]');
    expect(finalStage).toContain('CMD ["node", "/app/dist/main.mjs"]');
    expect(lines.filter((l) => /^(ENTRYPOINT|CMD)\b/i.test(l))).toHaveLength(2);
    expect(finalStage.join("\n")).toMatch(/apt-get install -y --no-install-recommends tini/);
  });

  it("creates the service user with a fixed non-zero id that the entry program uses", () => {
    expect(dockerfile).toMatch(/groupadd --system --gid 10001 bridge/);
    expect(dockerfile).toMatch(/useradd --system --uid 10001 --gid 10001 .*--shell \/usr\/sbin\/nologin bridge/);
    expect(entry).toMatch(/^SERVICE_UID=10001$/m);
    expect(entry).toMatch(/^SERVICE_GID=10001$/m);
  });

  it("copies by name only: no whole-repository copy, nothing of the portal, and the final stage gets only the built files", () => {
    const copies = lines.filter((l) => /^COPY\b/i.test(l));
    for (const c of copies) {
      expect(c).not.toMatch(/COPY\s+(--\S+\s+)*\.\s/);
      expect(c).not.toMatch(/\bapps\/|packages\/(core|connectors|ai|ui|modules)|supabase|\.env/);
    }
    const finalCopies = finalStage.filter((l) => /^COPY\b/i.test(l));
    expect(finalCopies.sort()).toEqual(
      [
        "COPY --chmod=0755 services/signal-bridge/entrypoint.sh /app/entrypoint.sh",
        "COPY --from=build /build/out/dist/main.mjs /app/dist/main.mjs",
        "COPY --from=build /build/signal-cli /opt/signal-cli",
        "COPY --from=build /usr/local/bin/node /usr/local/bin/node",
        "COPY services/signal-bridge/signal-cli.version /app/signal-cli.version",
      ].sort(),
    );
    // dev dependencies and sources stay in the build stage: the final stage installs nothing from npm
    expect(finalStage.join("\n")).not.toMatch(/npm |pnpm |yarn |node_modules|\.ts\b/);
  });

  it("installs the build tools from the lock file with integrity hashes and without install scripts", () => {
    expect(dockerfile).toMatch(/npm ci --ignore-scripts/);
    const lock = JSON.parse(read(`${PKG}bundle/package-lock.json`)) as { packages: Record<string, { integrity?: string; resolved?: string }> };
    const pkgs = Object.entries(lock.packages).filter(([k]) => k !== "");
    expect(pkgs.length).toBeGreaterThan(0);
    for (const [, p] of pkgs) {
      expect(p.integrity).toMatch(/^sha512-/);
      expect(p.resolved).toMatch(/^https:\/\/registry\.npmjs\.org\//);
    }
    const tools = JSON.parse(read(`${PKG}bundle/package.json`)) as { dependencies: Record<string, string> };
    expect(Object.keys(tools.dependencies).sort()).toEqual(["esbuild", "zod"]);
    // the zod in the bundle is the version the wire package pins
    const wire = JSON.parse(read(`${REPO}packages/signal-wire/package.json`)) as { dependencies: Record<string, string> };
    expect(tools.dependencies.zod).toBe(wire.dependencies.zod);
    for (const v of Object.values(tools.dependencies)) expect(v).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("starts nothing as root but the entry program, and signal-cli is never given a public address or read receipts", () => {
    expect(dockerfile).not.toMatch(/0\.0\.0\.0|send-read-receipts|--http\b/);
    expect(lines.join("\n")).not.toMatch(/signal-cli\s+(daemon|--config|--scrub-log|--http)/); // the relay starts it, nobody else
    const args = signalCliArgs("/data");
    expect(args).toContain("--http=127.0.0.1:7583");
    expect(args).not.toContain("--send-read-receipts");
    expect(args).toContain("--scrub-log");
    expect(args).toContain("--ignore-attachments");
  });
});

describe("Dockerfile.dockerignore", () => {
  it("excludes everything and lets in only what the Dockerfile copies by name", () => {
    const rules = ignoreFile.split("\n").filter((l) => l.trim() !== "" && !l.startsWith("#"));
    expect(rules[0]).toBe("*");
    const allowed = rules.filter((r) => r.startsWith("!")).map((r) => r.slice(1));
    for (const a of allowed) expect(a).toMatch(/^(services\/signal-bridge|packages\/signal-wire)\//);
    expect(allowed.join("\n")).not.toMatch(/\.env|apps|supabase/);
    // every COPY source of the Dockerfile is allowed in
    for (const c of lines.filter((l) => /^COPY\b/i.test(l) && !l.includes("--from="))) {
      const sources = c
        .replace(/^COPY\s+(--\S+\s+)*/i, "")
        .split(/\s+/)
        .slice(0, -1);
      for (const s of sources) expect(allowed.some((a) => s === a || s.startsWith(`${a}/`)), s).toBe(true);
    }
    expect(rules).toContain("**/node_modules");
  });
});

describe("railway.json", () => {
  it("has exactly the keys of spec 4.2 and the agreed values", () => {
    expect(railway).toEqual({
      $schema: "https://railway.com/railway.schema.json",
      build: {
        builder: "DOCKERFILE",
        dockerfilePath: "services/signal-bridge/Dockerfile",
        watchPatterns: ["services/signal-bridge/**", "packages/signal-wire/**"],
      },
      deploy: { healthcheckPath: "/healthz", healthcheckTimeout: 300, restartPolicyType: "ON_FAILURE", restartPolicyMaxRetries: 10 },
    });
    expect(Object.keys(railway).sort()).toEqual(["$schema", "build", "deploy"]);
  });

  it("has no replica, region, variable, start command or volume key anywhere", () => {
    expect(JSON.stringify(railway)).not.toMatch(/replica|region|variables|startCommand|volume|cron|multiRegion|numReplicas|draining|sleep/i);
  });
});

describe("entry program", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });

  /** Runs the real script with stand-in programs for id, mkdir, chown, setpriv and the command; they only write down what they got. */
  function run(uid: string): { calls: string[]; status: number | null } {
    const dir = mkdtempSync(join(tmpdir(), "entry-test-"));
    dirs.push(dir);
    const log = join(dir, "calls.log");
    const stub = (name: string, body: string): void => {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    stub("id", `echo ${uid}`);
    stub("mkdir", `echo "mkdir $*" >> "${log}"`);
    stub("chown", `echo "chown $*" >> "${log}"`);
    stub("setpriv", `echo "setpriv $*" >> "${log}"`);
    stub("relay-stand-in", `echo "command $*" >> "${log}"`);
    const r = spawnSync("/bin/sh", [here(`${PKG}entrypoint.sh`), "relay-stand-in", "one", "two"], { env: { PATH: dir }, encoding: "utf8" });
    const calls = readdirSync(dir).includes("calls.log") ? readFileSync(log, "utf8").trim().split("\n") : [];
    return { calls, status: r.status };
  }

  it("as root: gives /data to the service user, then drops to it for good before the command is started", () => {
    const { calls, status } = run("0");
    expect(status).toBe(0);
    expect(calls).toEqual([
      "mkdir -p /data",
      "chown -R -h 10001:10001 /data",
      "setpriv --reuid=10001 --regid=10001 --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs -- relay-stand-in one two",
    ]);
    // the command is never run directly while still root
    expect(calls.some((c) => c.startsWith("command "))).toBe(false);
  });

  it("as another user: touches nothing and just runs the command", () => {
    const { calls, status } = run("10001");
    expect(status).toBe(0);
    expect(calls).toEqual(["command one two"]);
  });

  it("source: never root after the drop, never the platform's run-as-root switch, prints and reads nothing", () => {
    expect(entry.startsWith("#!/bin/sh\n")).toBe(true);
    expect(entry).toMatch(/^set -eu$/m);
    expect(entry).not.toMatch(/RAILWAY_RUN_UID|sudo|su -|gosu|--reuid=0|--reuid 0|\benv\b|printenv|\becho\b|\bprintf\b|set -x/);
    expect(entry).toMatch(/exec setpriv .*--no-new-privs/);
    // exactly one place runs the command as root-less: both branches end in exec, nothing follows them
    expect(entry.trimEnd().endsWith('exec "$@"')).toBe(true);
    for (const v of RELAY_VARIABLES) expect(entry).not.toContain(v);
  });
});

describe("no secret, real address or real id in these files", () => {
  const files: Record<string, string> = { Dockerfile: dockerfile, "railway.json": JSON.stringify(railway), "signal-cli.version": versionText, entrypoint: entry, ignoreFile, README: readme, runbook, fetchScript };
  const ALLOWED_HOSTS = new Set(["github.com", "railway.com", "docs.railway.com", "signal.org", "www.gnu.org", "portal.example.test", "bridge.example.test", "example.test", "registry.npmjs.org", "support.signal.org", "docs.github.com"]);

  it("holds no secret-shaped string, number, e-mail address, UUID or unknown host", () => {
    for (const [name, text] of Object.entries(files)) {
      // the checksum of the release file and the image digests are public hashes, not secrets
      const stripped = text.replace(/\b[0-9a-f]{64}\b/g, "<hash>");
      expect(stripped, `${name}: long token`).not.toMatch(/(?<![\w/.:-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}(?![\w/.:-])/);
      expect(stripped, `${name}: phone number`).not.toMatch(/\+\d[\d ()-]{7,}\d/);
      expect(stripped, `${name}: e-mail`).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
      expect(stripped, `${name}: uuid`).not.toMatch(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i);
      expect(stripped, `${name}: key`).not.toMatch(/\b(sk-|ghp_|gho_|xox[bap]-|AKIA|eyJ[A-Za-z0-9_-]{10,})/);
      for (const m of stripped.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
        const host = (m[1] ?? "").toLowerCase().replace(/\.$/, "");
        expect(ALLOWED_HOSTS.has(host), `${name}: host ${host}`).toBe(true);
      }
    }
  });

  it("the README has the GPL statement and the variable names (names only)", () => {
    expect(readme).toMatch(/GPL-3\.0/);
    for (const v of ["SIGNAL_LANES", "SIGNAL_LANE_<CODE>_TO_BRIDGE", "SIGNAL_LANE_<CODE>_FROM_BRIDGE", "SIGNAL_BRIDGE_ID", "PORTAL_ORIGIN", "PORT"]) expect(readme).toContain(v);
    expect(readme).toContain(versionFields.version ?? "x");
    expect(readme).not.toMatch(/(SIGNAL_LANES|SIGNAL_BRIDGE_ID|PORTAL_ORIGIN)\s*=\s*\S/);
  });
});

describe("runbook agrees with H-126 and H-129", () => {
  it("uses the same names and the same order, and has no command line", () => {
    for (const s of ["signal-bridge", "/services/signal-bridge/railway.json", "RAILWAY_DOCKERFILE_PATH", "/services/signal-bridge/Dockerfile", "/healthz", "/services/signal-bridge/**", "/packages/signal-wire/**", "/data", "SIGNAL_BRIDGE_ID", "PORTAL_ORIGIN", "SIGNAL_LANES", "SIGNAL_LANE_<CODE>_TO_BRIDGE", "SIGNAL_LANE_<CODE>_FROM_BRIDGE", "New Variable", "Seal", "Deploy"]) {
      expect(runbook, s).toContain(s);
    }
    const order = ["Generate Domain", "Create secrets", "Check now"].map((s) => runbook.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(runbook).not.toMatch(/^\s*(\$|#!|sudo |docker |git |npm |pnpm |curl )/m);
    expect(runbook).not.toMatch(/```/);
    expect(runbook.indexOf("If something went wrong")).toBeLessThan(runbook.indexOf("Setup"));
  });
});
