// Static check: a "use client" module may not reach server-only code through its value imports.
// Failed deploy (Dec 7, 2026, the merge of T-378): the Monday buttons (a client component) imported one constant from `lib/monday-connection.ts`, which imports
// `lib/lane-modules.ts` -> `lib/guards.ts` (`next/headers`) and `@nichols/connectors/monday-settings` (`server-only`). Typecheck, lint and Vitest pass on that (Vitest ignores the
// directives and stubs `server-only`); only `next build` refuses it, and nothing in `pnpm test` runs a build. This test follows what the bundler follows:
//   from every "use client" file under apps/web, each import or re-export that is not type-only, transitively, through `@/…`, relative paths and the workspace packages' `exports`;
//   it stops at a "use server" module (a server action is a reference in the browser bundle, its imports are not followed);
//   it fails when a reached module imports `server-only` or `next/headers`.
// A constant, a type table or a fixed text that both sides need belongs in a plain module without server imports (see `lib/monday-action-text.ts`).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WEB = join(ROOT, "apps/web");
const SKIP_DIR = new Set(["node_modules", "dist", ".next", ".next-canary", ".next-e2e", ".turbo", "coverage", "test-results", "e2e", "public", "tests"]);
const DIRECTIVE_HEAD = /^\s*(\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*\s*["']use (client|server)["']/;
const SERVER_ONLY = new Set(["server-only", "next/headers"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** Workspace package name -> its directory and `exports` map. */
function workspacePackages(): Map<string, { dir: string; exports: Record<string, unknown> }> {
  const out = new Map<string, { dir: string; exports: Record<string, unknown> }>();
  const walk = (dir: string, depth: number): void => {
    const pkg = join(dir, "package.json");
    if (existsSync(pkg)) {
      const json = JSON.parse(readFileSync(pkg, "utf8")) as { name?: unknown; exports?: unknown };
      if (typeof json.name === "string") {
        const exp = typeof json.exports === "string" ? { ".": json.exports } : typeof json.exports === "object" && json.exports !== null ? (json.exports as Record<string, unknown>) : {};
        out.set(json.name, { dir, exports: exp });
      }
      return;
    }
    if (depth === 0) return;
    for (const name of readdirSync(dir)) {
      if (SKIP_DIR.has(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, depth - 1);
    }
  };
  walk(join(ROOT, "packages"), 3);
  return out;
}
const PACKAGES = workspacePackages();

function asFile(base: string): string | null {
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

function exportTarget(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "object" && v !== null) {
    const o = v as Record<string, unknown>;
    for (const k of ["import", "default", "require"]) {
      const t = exportTarget(o[k]);
      if (t !== null) return t;
    }
  }
  return null;
}

/** The `exports` target of a subpath, resolving `*` patterns (`./components/*` -> `./src/components/*.tsx`). */
function exportFor(exports: Record<string, unknown>, sub: string): string | null {
  if (Object.hasOwn(exports, sub)) return exportTarget(exports[sub]);
  for (const [key, value] of Object.entries(exports)) {
    const star = key.indexOf("*");
    if (star === -1) continue;
    const head = key.slice(0, star);
    const tail = key.slice(star + 1);
    if (sub.startsWith(head) && sub.endsWith(tail) && sub.length >= key.length - 1) {
      const target = exportTarget(value);
      return target === null ? null : target.replace("*", sub.slice(head.length, sub.length - tail.length));
    }
  }
  return null;
}

/**
 * The source file a specifier names. null for an external package (not followed). `undefined` when it is OURS (`@/…`, relative, or a workspace package) and cannot be resolved: the caller
 * records it, and a test asserts there are none (an import the check cannot follow is an import it cannot vouch for).
 */
function resolveImport(from: string, spec: string): string | null | undefined {
  if (spec.startsWith("@/")) return asFile(join(WEB, spec.slice(2))) ?? undefined;
  if (spec.startsWith(".")) return asFile(resolve(dirname(from), spec)) ?? undefined;
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  const pkg = PACKAGES.get(name);
  if (!pkg) return null;
  const sub = `.${spec.slice(name.length)}`;
  const target = exportFor(pkg.exports, sub);
  return target === null ? undefined : (asFile(join(pkg.dir, target)) ?? undefined);
}

function collectImports(sf: ts.SourceFile): string[] {
  const imports: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      // Only `import type …` is erased. With verbatimModuleSyntax `import { type A } from "x"` stays as `import "x"`, so it is a value import.
      if (!(n.importClause?.isTypeOnly === true)) imports.push(n.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      if (!n.isTypeOnly) imports.push(n.moduleSpecifier.text);
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const a0 = n.arguments[0];
      if (a0 && (ts.isStringLiteral(a0) || ts.isNoSubstitutionTemplateLiteral(a0))) imports.push(a0.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return imports;
}

type Parsed = { directive: "use client" | "use server" | null; imports: string[] };
const parsedCache = new Map<string, Parsed>();

function parse(file: string): Parsed {
  const hit = parsedCache.get(file);
  if (hit) return hit;
  const text = readFileSync(file, "utf8");
  const m = DIRECTIVE_HEAD.exec(text);
  const directive = m ? (`use ${m[2]}` as "use client" | "use server") : null;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports = collectImports(sf);
  const out = { directive, imports };
  parsedCache.set(file, out);
  return out;
}

const rel = (f: string): string => relative(ROOT, f);

/** The first chain from a client file to a server-only import, or null. */
const UNRESOLVED = new Set<string>();
function serverReach(entry: string): string[] | null {
  const seen = new Set<string>([entry]);
  const queue: { file: string; chain: string[] }[] = [{ file: entry, chain: [rel(entry)] }];
  while (queue.length > 0) {
    const { file, chain } = queue.shift() as { file: string; chain: string[] };
    const { imports } = parse(file);
    for (const spec of imports) {
      if (SERVER_ONLY.has(spec)) return [...chain, spec];
      const next = resolveImport(file, spec);
      if (next === undefined) UNRESOLVED.add(`${rel(file)} -> ${spec}`);
      if (next === null || next === undefined || seen.has(next)) continue;
      seen.add(next);
      if (parse(next).directive === "use server") continue; // a server action: only a reference crosses
      queue.push({ file: next, chain: [...chain, rel(next)] });
    }
  }
  return null;
}

describe("client components never reach server-only code", { timeout: 60_000 }, () => {
  const clients = sourceFiles(WEB).filter((f) => parse(f).directive === "use client");

  it("finds the client components and the workspace packages", () => {
    expect(clients.length).toBeGreaterThan(20);
    expect(PACKAGES.has("@nichols/connectors")).toBe(true);
    expect(PACKAGES.has("@nichols/ui")).toBe(true);
  });

  it("no \"use client\" file imports a value from a module that leads to server-only or next/headers", () => {
    const bad = clients.map((f) => serverReach(f)).filter((c): c is string[] => c !== null).map((c) => c.join(" -> "));
    expect(bad).toEqual([]);
  });

  it("every import of ours (@/, relative, workspace package) could be resolved and followed", () => {
    for (const f of clients) serverReach(f);
    expect([...UNRESOLVED]).toEqual([]);
  });

  it("follows import() and require() with a literal, resolves exports patterns, and counts { type A } as a value import", () => {
    expect(resolveImport(join(WEB, "x.ts"), "@nichols/ui/components/button")).not.toBeUndefined();
    expect(resolveImport(join(WEB, "x.ts"), "@/lib/does-not-exist")).toBeUndefined();
    const code = 'import { type A } from "x"; import type { B } from "y"; export type { C } from "z"; const m = import("lazy"); const r = require("req"); import("a" + b);';
    expect(collectImports(ts.createSourceFile("p.ts", code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS))).toEqual(["x", "lazy", "req"]);
  });

  it("the check itself sees the chain that broke the deploy (the server module of the Monday row does reach server code)", () => {
    const chain = serverReach(join(WEB, "lib/monday-connection.ts"));
    expect(chain).not.toBeNull();
    expect(serverReach(join(WEB, "lib/monday-action-text.ts"))).toBeNull();
  });

  it("the Monday buttons take their sentences from the client-safe table", () => {
    const text = readFileSync(join(WEB, "components/monday-connection-actions.tsx"), "utf8");
    expect(text).toContain('from "@/lib/monday-action-text"');
    expect(text).not.toMatch(/from "@\/lib\/monday-connection"/);
  });
});
