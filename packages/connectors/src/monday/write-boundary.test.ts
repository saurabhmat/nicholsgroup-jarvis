// T-170 (security suite): Monday writes (T-381), rule 5 and rule 6 proof.
// Rule 5 boundary for the Monday write path (T-381): the Monday write client is BUILT in exactly one file, the approvals-only writer wiring (monday/writer-entry.ts), which only the connectors write subpath
// re-exports to packages/modules/approvals; no production file but the write client names a mutation; the reader's query table still holds no mutation; and no route, page, job or tool can reach the
// writer. A test file is not production. The first assertions prove the scan finds what it must.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MONDAY_QUERIES } from "./queries";
import { MONDAY_MUTATIONS } from "./write-client";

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
const M = "packages/connectors/src/monday/";
// The scans, as named constants so that negative controls can prove each one catches what it must (T-381 A2).
// No quote is required before the word: a GraphQL comment or a line break may come first ("# c\nmutation X{a}"). Comments of the SOURCE file are stripped first (`stripComments`), the pattern is not weakened.
// A text built by concatenation ("mut" + "ation X {a}") cannot be caught by any regex: that case relies on the restricted names (createMondayHttp, createMondayApiFor, MONDAY_MUTATIONS) instead.
const MUTATION_TEXT = /\bmutation\b\s*[A-Za-z_({$]/;
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const HTTP_FACTORY_REF = /\bcreateMondayHttp\b/;
const TEST_HARNESS_REF = /@nichols\/connectors\/testing\/monday\b/;
const WRITER_ENTRY_REF = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["'](?:\.\.?\/)+(?:monday\/)?writer-entry["']/;
const WRITE_SUBPATH_REF = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["']@nichols\/connectors\/write["']/;
const API_FACTORY_REF = /\bcreateMondayApiFor\b|\bMONDAY_MUTATIONS\b/;

describe("the scans find what they must (negative controls)", () => {
  it("the mutation-text scan catches an anonymous and a NAMED mutation in each kind of string, and not a query", () => {
    for (const t of ["# c\nmutation X{a}", "`# c\nmutation X{a}`", "`mutation { a }`", '"mutation ($a: ID!) { a }"', "`mutation Rename($a: ID!) { a }`", "'mutation  X{a}'", "`\nmutation\n($a: ID!)`"]) expect(MUTATION_TEXT.test(t), t).toBe(true);
    for (const t of ["`query ($a: ID!) { a }`", '"the mutation. Done"', "`mutations`"]) expect(MUTATION_TEXT.test(t), t).toBe(false);
  });
  it("the writer-entry scan catches a static import, a dynamic import, a require and a re-export, relative at any depth", () => {
    for (const t of ['import { x } from "./writer-entry";', 'export { x } from "../monday/writer-entry";', 'const m = await import("./writer-entry");', 'const m = require("../../monday/writer-entry");', 'import "./writer-entry";', "export * from '../writer-entry';"]) expect(WRITER_ENTRY_REF.test(t), t).toBe(true);
    for (const t of ['import { x } from "./writer";', 'import { x } from "./other-writer-entry-x";']) expect(WRITER_ENTRY_REF.test(t), t).toBe(false);
  });
  it("the write-subpath scan catches static, dynamic and re-exported uses, and not another subpath", () => {
    for (const t of ['import { w } from "@nichols/connectors/write";', 'export { w } from "@nichols/connectors/write";', 'const m = await import("@nichols/connectors/write");', 'import "@nichols/connectors/write";']) expect(WRITE_SUBPATH_REF.test(t), t).toBe(true);
    for (const t of ['import { w } from "@nichols/connectors/writer";', 'import { w } from "@nichols/connectors";']) expect(WRITE_SUBPATH_REF.test(t), t).toBe(false);
  });
  it("only the API file, the write client and this test name the table-taking factory or the mutation table", () => {
    const named = production().filter((f) => API_FACTORY_REF.test(text(f))).map(rel).filter((f) => !f.startsWith("packages/eslint-plugin/src/")).sort();
    expect(named).toEqual([`${M}api.ts`, `${M}write-client.ts`]);
    expect(API_FACTORY_REF.test("createMondayApiFor(deps, t)")).toBe(true);
    expect(API_FACTORY_REF.test("MONDAY_MUTATIONS.x")).toBe(true);
    expect(API_FACTORY_REF.test("createMondayApi(deps)")).toBe(false);
  });
});

describe("the Monday write path is reachable only from approvals", () => {
  it("only the write client, the writer (a type) and the writer wiring (and the test harness) name the factory or the client type, and exactly two files build a client", () => {
    const named = production()
      .filter((f) => /createMondayWriteClient|MondayWriteClient/.test(text(f)))
      .map(rel)
      .filter((f) => !f.startsWith("packages/eslint-plugin/src/"))
      .sort();
    expect(named).toEqual([`${M}write-client.ts`, `${M}writer-entry.ts`, `${M}writer.ts`, "packages/connectors/src/testing/monday-harness.ts"]);
    const callers = production().filter((f) => /(?<!function )createMondayWriteClient\s*\(/.test(text(f))).map(rel);
    expect(callers.sort()).toEqual([`${M}writer-entry.ts`, "packages/connectors/src/testing/monday-harness.ts"]);
    expect(text(join(root, `${M}writer.ts`))).toMatch(/import \{[^}]*type MondayWriteClient[^}]*\} from "\.\/write-client"/);
    expect(text(join(root, `${M}writer.ts`))).not.toMatch(/import \{[^}]*createMondayWriteClient/);
  });

  it("the writer and its reconciler are named only by the writer wiring, the write subpath and the approvals wiring; the wiring file is imported by the write subpath only", () => {
    const named = production()
      .filter((f) => /\bmondayWriter\b|\bmondayReconciler\b/.test(text(f)))
      .map(rel)
      .filter((f) => !f.startsWith("packages/eslint-plugin/src/"))
      .sort();
    expect(named.filter((f) => !f.startsWith("packages/modules/approvals/"))).toEqual([`${M}writer-entry.ts`, "packages/connectors/src/write/index.ts"]);
    expect(named.filter((f) => f.startsWith("packages/modules/approvals/"))).toEqual(["packages/modules/approvals/src/server/wire.ts"]);
    const importers = production()
      .filter((f) => WRITER_ENTRY_REF.test(text(f)))
      .map(rel)
      .sort();
    expect(importers).toEqual(["packages/connectors/src/write/index.ts"]);
    // the shared wiring (guard, API client, reads) is imported by the two reader entries and the writer wiring only
    const wiring = production()
      .filter((f) => /from "\.\/monday-wiring"/.test(text(f)))
      .map(rel)
      .sort();
    expect(wiring).toEqual([`${M}reader-entry.ts`, `${M}settings-entry.ts`, `${M}writer-entry.ts`]);
    // nothing outside approvals imports the write subpath (apps, other modules, jobs, tools)
    const importsWrite = production()
      .filter((f) => WRITE_SUBPATH_REF.test(text(f)))
      .map(rel)
      .filter((f) => !f.startsWith("packages/modules/approvals/") && !f.startsWith("packages/eslint-plugin/src/"));
    expect(importsWrite).toEqual([]);
  });

  it("a mutation text exists in the write client only; the read table holds no mutation and the write table holds no query", () => {
    const withMutation = production()
      .filter((f) => rel(f).startsWith("packages/connectors/src/") && MUTATION_TEXT.test(stripComments(text(f))))
      .map(rel);
    expect(withMutation).toEqual([`${M}write-client.ts`]);
    for (const t of Object.values(MONDAY_QUERIES)) expect(t.trimStart().startsWith("query"), t).toBe(true);
    for (const t of Object.values(MONDAY_MUTATIONS)) expect(t.startsWith("mutation ("), t).toBe(true);
    expect(Object.keys(MONDAY_QUERIES).filter((k) => Object.hasOwn(MONDAY_MUTATIONS, k))).toEqual([]);
    // no query text is ever built from input: the texts are constants, only variables vary
    expect(text(join(root, `${M}write-client.ts`))).not.toMatch(/\$\{[^}]*(variables|vars|input|name|body)/);
  });

  it("the writer reaches Monday only through the guarded read client and the write client: no fetch, no token read, no console, no host", () => {
    for (const f of ["writer.ts", "reconciler.ts", "write-guard.ts", "values.ts", "action-schema.ts"]) {
      const t = text(join(root, M, f));
      expect(t, f).not.toMatch(/\bfetch\(|XMLHttpRequest|getToken|tokens\.|accessToken|console\.|api\.monday\.com|process\.env/);
    }
    expect(text(join(root, `${M}write-client.ts`))).not.toMatch(/\bfetch\(|getToken\(|console\./);
    // the reconciler holds no write client and no executeWrite
    const recon = text(join(root, `${M}reconciler.ts`));
    expect(recon).not.toMatch(/write-client|WriteClient|executeWrite|createMondayWriter/);
  });

  it("the write subpath exports the writer and its reconciler (the approvals module's door) but never the write client; the read client's wiring does not build either", () => {
    const write = text(join(root, "packages/connectors/src/write/index.ts"));
    expect(write).toMatch(/export \{ mondayReconciler, mondayWriter \} from "\.\.\/monday\/writer-entry"/);
    expect(write).not.toMatch(/createMondayWriteClient|MondayWriteClient|write-client/);
    expect(text(join(root, `${M}monday-wiring.ts`))).not.toMatch(/write-client|createMondayWriteClient|writer-entry|mondayWriter|createMondayWriter|createMondayReconciler/);
    for (const f of ["reader-entry.ts", "settings-entry.ts"]) expect(text(join(root, M, f)), f).not.toMatch(/write-client|createMondayWriteClient|writer-entry|mondayWriter|createMondayWriter/);
  });

  it("the pure write module (`monday-write-pure`) reaches no server-only file, no Vault, no wiring and no write client through its runtime imports", () => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const t = text(file);
      expect(t, rel(file)).not.toMatch(/import "server-only"/);
      for (const m of t.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]*)";/gm)) {
        const target = resolve(dirname(file), m[1] as string);
        const ts = existsSync(`${target}.ts`) ? `${target}.ts` : join(target, "index.ts");
        expect(rel(ts), `${rel(file)} -> ${m[1] as string}`).not.toMatch(/vault\/(?!secret)|monday-wiring|writer-entry|write-client|reader-entry|settings-entry|\/write\/index/);
        walk(ts);
      }
    };
    walk(join(root, `${M}write-pure.ts`));
    expect(seen.size).toBeGreaterThan(3);
  });

  it("the Monday disconnect closes the connection's open actions through the purger and nothing else of the write path", () => {
    const d = text(join(root, `${M}disconnect.ts`));
    expect(d).not.toMatch(/write-client|writer|fetch\(/);
    expect(text(join(root, `${M}monday-wiring.ts`))).toMatch(/purgers: \[\{ name: "monday_actions"/);
  });
});

describe("T-381 second pass: the HTTP client factory and the test harness subpath", () => {
  it("stripComments removes block and line comments, so a comment naming a mutation is not a hit, and a real text still is", () => {
    expect(MUTATION_TEXT.test(stripComments("// a mutation Foo here\n/** one mutation (x) */ const a = 1;"))).toBe(false);
    expect(MUTATION_TEXT.test(stripComments('const q = `mutation X { a }`; // fine'))).toBe(true);
    // a concatenated text is NOT caught by the regex (documented above): the restricted names cover it
    expect(MUTATION_TEXT.test('"mut" + "ation X {a}"')).toBe(false);
  });
  it("only api.ts names createMondayHttp among production files", () => {
    const named = production().filter((f) => HTTP_FACTORY_REF.test(text(f))).map(rel).filter((f) => !f.startsWith("packages/eslint-plugin/src/")).sort();
    expect(named).toEqual([`${M}api.ts`, `${M}http.ts`]);
    expect(HTTP_FACTORY_REF.test("createMondayHttp({})")).toBe(true);
    expect(HTTP_FACTORY_REF.test("createMondayApi({})")).toBe(false);
  });
  it("no production file imports the connectors test harness subpath", () => {
    const hits = production().filter((f) => TEST_HARNESS_REF.test(text(f))).map(rel).filter((f) => !f.startsWith("packages/eslint-plugin/src/"));
    expect(hits).toEqual([]);
    expect(TEST_HARNESS_REF.test('import { x } from "@nichols/connectors/testing/monday";')).toBe(true);
  });
});
