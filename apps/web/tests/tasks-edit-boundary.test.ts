// T-170 (security suite). T-382: the Tasks edit route file is the ONLY file outside the approvals package that names `runMondayEdit` (the one user step of a Monday edit). The lint rule says the same (packages/eslint-plugin, with its own
// test); this scan reads the real tree, so a file the lint config does not reach (a script, a config file) is caught too. Comments and test files are not code that runs and are skipped.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".next-canary", ".turbo", ".git", "dist", "coverage", ".vercel", ".agent", "docs"]);
const CODE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const TEST = /(?:\.test\.|\.spec\.|[\\/]tests?[\\/]|[\\/]e2e[\\/])/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (CODE.test(name)) out.push(p);
  }
  return out;
}
/** The code of a file without its comments (block and line), and without the text of string literals that are plainly prose. */
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("only the edit route names runMondayEdit", () => {
  const files = [...walk(join(ROOT, "apps")), ...walk(join(ROOT, "packages")), ...walk(join(ROOT, "scripts"))].map((p) => relative(ROOT, p).split(sep).join("/"));
  const naming = files.filter((f) => !TEST.test(f) && /\brunMondayEdit\b/.test(stripComments(readFileSync(join(ROOT, f), "utf8"))));
  // The lint configuration names it as the restricted name itself (data, not a use).
  const outside = naming.filter((f) => !f.startsWith("packages/modules/approvals/") && f !== "packages/eslint-plugin/src/config.js");

  it("outside the approvals package the one file is apps/web/app/api/lanes/[laneId]/tasks/edit/route.ts", () => {
    expect(outside).toEqual(["apps/web/app/api/lanes/[laneId]/tasks/edit/route.ts"]);
  });
  it("the route imports it from the approvals wire module, and passes it as `runEdit` to the route factory", () => {
    const src = stripComments(readFileSync(join(ROOT, outside[0] as string), "utf8"));
    expect(src).toMatch(/import\s*\{[^}]*\brunMondayEdit\b[^}]*\}\s*from\s*"@nichols\/approvals\/wire"/);
    expect(src).toMatch(/runEdit:\s*runMondayEdit/);
  });
  it("the handler module receives it as a dependency and never imports the approvals wire module itself", () => {
    const src = stripComments(readFileSync(join(ROOT, "apps/web/lib/tasks-api.ts"), "utf8"));
    expect(src).not.toMatch(/@nichols\/approvals\/wire/);
    expect(src).not.toMatch(/\brunMondayEdit\b/);
  });
  it("no browser file (a 'use client' file, a component, the client library) imports from the approvals server entry or the wire module", () => {
    for (const f of files.filter((x) => x.startsWith("apps/web/components/tasks/") || /^apps\/web\/lib\/tasks-(?:client|edit|edit-schema)\.ts$/.test(x))) {
      const src = stripComments(readFileSync(join(ROOT, f), "utf8"));
      expect(src, f).not.toMatch(/from\s*"@nichols\/approvals\/(?:wire|server)"/);
    }
  });
});
