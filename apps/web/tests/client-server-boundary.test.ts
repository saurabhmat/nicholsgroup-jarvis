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
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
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

/** The source file a specifier names, or null for an external package (not followed). */
function resolveImport(from: string, spec: string): string | null {
  if (spec.startsWith("@/")) return asFile(join(WEB, spec.slice(2)));
  if (spec.startsWith(".")) return asFile(resolve(dirname(from), spec));
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  const pkg = PACKAGES.get(name);
  if (!pkg) return null;
  const sub = `.${spec.slice(name.length)}`;
  const target = exportTarget(pkg.exports[sub === "." ? "." : sub]);
  return target === null ? null : asFile(join(pkg.dir, target));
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
  const imports: string[] = [];
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const c = st.importClause;
      // `import type …`, or named imports that are all `type`: erased at build time. A bare `import "x"` (no clause) is a value import.
      const typeOnly = c !== undefined && (c.isTypeOnly || (c.name === undefined && c.namedBindings !== undefined && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly)));
      if (!typeOnly) imports.push(st.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      const typeOnly = st.isTypeOnly || (st.exportClause !== undefined && ts.isNamedExports(st.exportClause) && st.exportClause.elements.length > 0 && st.exportClause.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) imports.push(st.moduleSpecifier.text);
    }
  }
  const out = { directive, imports };
  parsedCache.set(file, out);
  return out;
}

const rel = (f: string): string => relative(ROOT, f);

/** The first chain from a client file to a server-only import, or null. */
function serverReach(entry: string): string[] | null {
  const seen = new Set<string>([entry]);
  const queue: { file: string; chain: string[] }[] = [{ file: entry, chain: [rel(entry)] }];
  while (queue.length > 0) {
    const { file, chain } = queue.shift() as { file: string; chain: string[] };
    const { imports } = parse(file);
    for (const spec of imports) {
      if (SERVER_ONLY.has(spec)) return [...chain, spec];
      const next = resolveImport(file, spec);
      if (next === null || seen.has(next)) continue;
      seen.add(next);
      if (parse(next).directive === "use server") continue; // a server action: only a reference crosses
      queue.push({ file: next, chain: [...chain, rel(next)] });
    }
  }
  return null;
}

describe("client components never reach server-only code", () => {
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
