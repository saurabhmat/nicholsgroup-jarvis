// T-170 (security suite): listed in scripts/security-suite.json.
// T-398 (rule 5, docs/specs/signal.md 10.3): the Signal send route is the ONE file outside the approvals package that names the one-step send, and nothing else in the web app reaches a writer, the approvals entries or
// the bridge's send endpoint. The ESLint rule (packages/eslint-plugin, `sendSignalMessage` allowed only from the route file) says the same; this test reads the source, with negative controls so the scan can fail.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = join(__dirname, "..");
const ROUTE = "app/api/lanes/[laneId]/texts/send/route.ts";
// built from parts so that THIS file does not name the function it scans for
const FN = ["send", "Signal", "Message"].join("");
const SKIP = new Set(["node_modules", ".next", ".next-canary", "coverage", "test-results"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
}
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const all = walk(WEB).map((f) => relative(WEB, f));
const code = all.filter((f) => !/\.test\.tsx?$/.test(f) && !f.startsWith("tests/"));
const namesFn = (src: string): boolean => new RegExp(`\\b${FN}\\b`).test(strip(src));

describe("rule 5: who names the one-step Signal send", () => {
  it("negative controls: the scan finds the name in code and not in a comment", () => {
    expect(namesFn(`import { ${FN} } from "x";`)).toBe(true);
    expect(namesFn(`run: ${FN},`)).toBe(true);
    expect(namesFn(`// ${FN} is only in the route\nconst a = 1;`)).toBe(false);
  });
  it("only the send route file names it, and it names it in its import and its call", () => {
    const naming = code.filter((f) => namesFn(readFileSync(join(WEB, f), "utf8")));
    expect(naming).toEqual([ROUTE]);
    const route = strip(readFileSync(join(WEB, ROUTE), "utf8"));
    expect(route).toMatch(new RegExp(`import \\{[^}]*\\b${FN}\\b[^}]*\\} from "@nichols/approvals/wire"`));
    expect(route).toMatch(new RegExp(`run: ${FN}\\b`));
  });
  it("the route file exports POST only, and passes the session's guards, never a service client", () => {
    const route = strip(readFileSync(join(WEB, ROUTE), "utf8"));
    expect([...route.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1])).toEqual(["POST"]);
    expect(route).not.toMatch(/getLaneJobClient|getSupabaseSecretKey|service_role|jobRpc/);
  });
  it("no other Signal route, page, library or component imports a writer, a reconciler, the bridge client or the send endpoint", () => {
    const signalish = code.filter((f) => /signal/i.test(f) || f.startsWith("app/api/lanes/[laneId]/texts/") || f === "app/[laneId]/texts/page.tsx");
    expect(signalish.length).toBeGreaterThanOrEqual(20);
    for (const f of signalish) {
      const s = strip(readFileSync(join(WEB, f), "utf8"));
      expect(s, f).not.toMatch(/\bsignalWriter\b|\bsignalReconciler\b|\bcreateSignalWriter\b|\bcreateSignalReconciler\b|\/v1\/send\b|\/v1\/sent\/lookup|signal\/writer|signal\/reconciler|executeWrite|\bapproveAndExecute|\bproposeEmailAction\b/);
      expect(s, f).not.toMatch(/@nichols\/connectors\/signal(?!-settings|-pure|-write-pure)/);
    }
  });
});

describe("the browser files", () => {
  const client = code.filter((f) => f.startsWith("components/signal/") && /^"use client"/.test(readFileSync(join(WEB, f), "utf8")));
  it("the composer and New message are client files that import no server package and no server-only library", () => {
    expect(client.map((f) => f.split("/").pop()).sort()).toEqual(expect.arrayContaining(["signal-composer.tsx", "signal-live.tsx", "signal-new-message.tsx"]));
    for (const f of client) {
      const s = strip(readFileSync(join(WEB, f), "utf8"));
      expect(s, f).not.toMatch(/from "@nichols\/(approvals|connectors|core)[^"]*"/);
      expect(s, f).not.toMatch(/from "@\/lib\/(signal-send-api|signal-send-real|signal-send-gates|signal-peers-real|signal-texts-real|signal-texts|guards)"/);
      expect(s, f).not.toMatch(/server-only|node:crypto|process\.env/);
    }
  });
  it("every fetch of the browser files goes to the portal's own Signal routes", () => {
    for (const f of client) {
      const s = strip(readFileSync(join(WEB, f), "utf8"));
      for (const m of s.matchAll(/fetch\(\s*(`[^`]*`|"[^"]*")/g)) expect(m[1], f).toMatch(/^`\/api\/lanes\/\$\{encodeURIComponent\(laneId\)\}\/texts\/(send|contacts|start|updates|read)\b/);
    }
  });
  it("the unsent text is never put in storage except for the authenticator trip, and never in a URL or a log", () => {
    const s = strip(readFileSync(join(WEB, "components/signal/signal-composer.tsx"), "utf8"));
    expect(s).not.toMatch(/localStorage|console\.|document\.cookie/);
    expect([...s.matchAll(/sessionStorage\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(["getItem", "getItem", "removeItem", "setItem"]);
    expect(s).not.toMatch(/router\.(push|replace)\([^)]*(text|raw)/);
  });
  it("the send route's library has no log line that can carry the text", () => {
    const s = strip(readFileSync(join(WEB, "lib/signal-send-api.ts"), "utf8"));
    for (const m of s.matchAll(/console\.\w+\(([^;]*)\);/g)) expect(m[1], m[0]).toMatch(/e instanceof Error \? e\.name : typeof e/);
  });
  it("the route files exist", () => {
    for (const r of ["send", "contacts", "start"]) expect(existsSync(join(WEB, `app/api/lanes/[laneId]/texts/${r}/route.ts`))).toBe(true);
  });
});
