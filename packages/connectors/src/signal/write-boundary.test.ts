// T-170 (security suite): Signal sending (T-397), rule 5 proof.
// Rule 5 boundary for the Signal write path: the bridge's `/v1/send` is named in exactly one production file (the writer, plus the fake relay of the tests), the writer and its reconciler are built in one wiring
// file that only the connectors write subpath re-exports to packages/modules/approvals, no route, page, job, tool or other connector file can reach them, and the read client still has no send. A test file is
// not production. The first assertions prove the scans find what they must.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../../..");
function production(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", ".next", ".next-canary", "dist", ".turbo", ".git", "test-stubs"].includes(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mts)$/.test(name) && !/\.(test|spec)\./.test(name)) files.push(p);
    }
  };
  walk(join(root, "apps"));
  walk(join(root, "packages"));
  return files;
}
const rel = (f: string) => relative(root, f);
const text = (f: string) => readFileSync(f, "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const S = "packages/connectors/src/signal/";
const SEND_PATH = /["'`]\/v1\/(?:send|sent\/lookup)["'`]/;
const WRITER_ENTRY_REF = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["'](?:\.\.?\/)+(?:signal\/)?writer-entry["']/;
const WRITE_SUBPATH_REF = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["']@nichols\/connectors\/write["']/;

describe("the scans find what they must (negative controls)", () => {
  it("the path scan catches a quoted send and lookup path and not the read paths", () => {
    for (const t of ['const p = "/v1/send";', "const p = '/v1/sent/lookup';", "`/v1/send`"]) expect(SEND_PATH.test(t), t).toBe(true);
    for (const t of ['const p = "/v1/contacts";', '"/v1/link/start"', "// /v1/send in a comment"]) expect(SEND_PATH.test(stripComments(t)), t).toBe(false);
  });
  it("the writer-entry scan catches a static import, a dynamic import, a require and a re-export", () => {
    for (const t of ['import { x } from "./writer-entry";', 'export { x } from "../signal/writer-entry";', 'await import("./writer-entry")', 'require("../../signal/writer-entry")']) expect(WRITER_ENTRY_REF.test(t), t).toBe(true);
    for (const t of ['import { x } from "./writer";', 'import { x } from "./other-writer-entry-x";']) expect(WRITER_ENTRY_REF.test(t), t).toBe(false);
  });
  it("the write-subpath scan catches static, dynamic and re-exported uses, and not another subpath", () => {
    for (const t of ['import { w } from "@nichols/connectors/write";', 'export { w } from "@nichols/connectors/write";', 'await import("@nichols/connectors/write")']) expect(WRITE_SUBPATH_REF.test(t), t).toBe(true);
    for (const t of ['import { w } from "@nichols/connectors/signal-write-pure";', 'import { w } from "@nichols/connectors";']) expect(WRITE_SUBPATH_REF.test(t), t).toBe(false);
  });
});

describe("the Signal write path is reachable only from approvals", () => {
  it("the send and lookup paths are named in the writer only (and the fake relay of the tests); the read client's path table has neither", () => {
    const named = production()
      .filter((f) => rel(f).startsWith("packages/connectors/src/") && SEND_PATH.test(stripComments(text(f))))
      .map(rel)
      .sort();
    expect(named).toEqual([`${S}writer.ts`, "packages/connectors/src/testing/msw/signal/handlers.ts"]);
    // the relay service itself is a separate program with its own tests (services/signal-bridge); nothing else in the apps or packages names them
    const elsewhere = production()
      .filter((f) => !rel(f).startsWith("packages/connectors/src/") && SEND_PATH.test(stripComments(text(f))))
      .map(rel)
      .filter((f) => !f.startsWith("packages/eslint-plugin/src/"));
    expect(elsewhere).toEqual([]);
    expect(stripComments(text(join(root, `${S}constants.ts`)))).not.toMatch(/\/v1\/send|sent\/lookup/);
  });

  it("the writer and its reconciler are named only by the writer wiring, the write subpath and the approvals wiring; the wiring file is imported by the write subpath only", () => {
    const named = production()
      .filter((f) => /\bsignalWriter\b|\bsignalReconciler\b/.test(text(f)))
      .map(rel)
      .filter((f) => !f.startsWith("packages/eslint-plugin/src/"))
      .sort();
    expect(named.filter((f) => !f.startsWith("packages/modules/approvals/"))).toEqual([`${S}writer-entry.ts`, "packages/connectors/src/write/index.ts"]);
    expect(named.filter((f) => f.startsWith("packages/modules/approvals/"))).toEqual(["packages/modules/approvals/src/server/wire.ts"]);
    const importers = production()
      .filter((f) => WRITER_ENTRY_REF.test(text(f)))
      .map(rel)
      .sort();
    expect(importers).toEqual(["packages/connectors/src/write/index.ts"]);
    // nothing outside approvals imports the write subpath (apps, other modules, jobs, tools)
    const importsWrite = production()
      .filter((f) => WRITE_SUBPATH_REF.test(text(f)))
      .map(rel)
      .filter((f) => !f.startsWith("packages/modules/approvals/") && !f.startsWith("packages/eslint-plugin/src/"));
    expect(importsWrite).toEqual([]);
  });

  it("the writer and the reconciler are built from createSignalWriter and createSignalReconciler in the wiring file (and the test harness) only", () => {
    const builders = production()
      .filter((f) => /\bcreateSignalWriter\s*\(|\bcreateSignalReconciler\s*\(|\bcreateSignalReadback\s*\(/.test(stripComments(text(f))))
      .map(rel)
      .filter((f) => !f.startsWith("packages/eslint-plugin/src/"))
      .sort();
    expect(builders).toEqual([`${S}reconciler.ts`, `${S}test-harness.ts`, `${S}writer-entry.ts`, `${S}writer.ts`]);
  });

  it("the read client and the other Signal wiring (settings, jobs, links, health, webhook) import neither the writer nor its wiring", () => {
    for (const f of ["client.ts", "links.ts", "wiring.ts", "settings-entry.ts", "jobs-entry.ts", "health.ts", "health-run.ts", "webhook.ts", "guard.ts", "secrets.ts", "signed-call.ts", "link-store.ts", "ingest-store.ts"]) {
      expect(text(join(root, S, f)), f).not.toMatch(/\.\/writer|writer-entry|reconciler|createSignalWriter|executeWrite/);
    }
    expect(text(join(root, `${S}client.ts`))).not.toMatch(/\bsend\b\s*\(|"\/v1\/send"/);
  });

  it("the signed call knows no endpoint (it cannot send or read a message by itself), and the writer reaches the relay only through it: no fetch, no secret read, no console, no host", () => {
    const call = text(join(root, `${S}signed-call.ts`));
    expect(stripComments(call)).not.toMatch(/\/v1\//);
    for (const f of ["writer.ts", "reconciler.ts", "write-pure.ts", "actions-store.ts"]) {
      const t = stripComments(text(join(root, S, f)));
      expect(t, f).not.toMatch(/\bfetch\(|XMLHttpRequest|secrets\.read|\.reveal\(|console\.|process\.env|createHttpClient|signRequest/);
    }
  });

  it("the reconciler holds no write path and no executeWrite", () => {
    const recon = stripComments(text(join(root, `${S}reconciler.ts`)));
    expect(recon).not.toMatch(/executeWrite|createSignalWriter|claims|recipients/);
  });

  it("the write subpath exports the writer and its reconciler (the approvals module's door) but never the signed call or the relay paths", () => {
    const write = text(join(root, "packages/connectors/src/write/index.ts"));
    expect(write).toMatch(/export \{ signalReconciler, signalWriter \} from "\.\.\/signal\/writer-entry"/);
    expect(write).not.toMatch(/createSignalCall|signed-call|WRITE_PATHS/);
  });

  it("the pure write module (`signal-write-pure`) reaches no server-only file, no Vault, no wiring and no writer through its runtime imports", () => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const t = text(file);
      expect(t, rel(file)).not.toMatch(/import "server-only"/);
      for (const m of t.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]*)";/gm)) {
        const target = resolve(dirname(file), m[1] as string);
        const ts = existsSync(`${target}.ts`) ? `${target}.ts` : join(target, "index.ts");
        expect(rel(ts), `${rel(file)} -> ${m[1] as string}`).not.toMatch(/vault\/|wiring|writer|signed-call|actions-store|\/write\/index/);
        walk(ts);
      }
    };
    walk(join(root, `${S}write-pure.ts`));
    expect(seen.size).toBe(1);
  });

  it("Disconnect closes the connection's open sends BEFORE the bridge forgets the keys, and fails closed when it cannot", () => {
    const links = stripComments(text(join(root, `${S}links.ts`)));
    const purge = links.indexOf("store.purgeActions(");
    const unlink = links.indexOf("client.unlinkLocal(laneId, row, actorUserId);");
    const disconnect = links.indexOf("store.disconnect(");
    expect(purge).toBeGreaterThan(0);
    expect(purge).toBeLessThan(unlink);
    expect(unlink).toBeLessThan(disconnect);
    expect(text(join(root, `${S}link-store.ts`))).toMatch(/signal_actions_purge_connection/);
  });
});
