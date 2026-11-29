// T-306 (spec 13.3, 13.4, 16 test 19), written first so the later group tasks inherit it. The group view is a way of looking, never a permission, and it
// stores nothing. Scans (comments removed) of every group file:
//   * no direct database call: no `.rpc(`, `.from(`, `.schema(`, no import of the lane router, briefing actions, briefing-auto or an AI provider;
//   * nothing reads a lane code or a group from the URL, a form, a cookie or storage;
//   * no server action under app/group (version 1 writes nothing);
//   * no sessionStorage / localStorage / React cache key / log field carrying the word group (P-8): logs carry `laneId` only.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = resolve(__dirname, "..");
function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : [f];
  });
}
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const groupFiles = [
  ...readdirSync(join(WEB, "lib")).filter((n) => /^group-.*\.ts$/.test(n) && !/\.test\.ts$/.test(n)).map((n) => join(WEB, "lib", n)),
  ...readdirSync(join(WEB, "components")).filter((n) => /^group-.*\.tsx$/.test(n) && !/\.test\.tsx$/.test(n)).map((n) => join(WEB, "components", n)),
  ...walk(join(WEB, "app", "group")).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)),
];
const code = (f: string) => strip(readFileSync(f, "utf8"));

describe("group files make no database call of their own", () => {
  it("the scan found the group files (a rename cannot silently empty it)", () => {
    const names = groupFiles.map((f) => relative(WEB, f));
    for (const n of ["lib/group-lanes.ts", "lib/group-page.ts", "lib/group-setting.ts", "app/group/layout.tsx", "app/group/page.tsx"]) expect(names, n).toContain(n);
  });

  it.each(groupFiles.map((f) => [relative(WEB, f), f] as const))("%s: no .rpc(, .from(, .schema( and no lane router, briefing or AI import", (_n, f) => {
    const c = code(f);
    expect(c).not.toMatch(/\.rpc\s*\(/);
    expect(c).not.toMatch(/\.from\s*\(/);
    expect(c).not.toMatch(/\.schema\s*\(/);
    expect(c).not.toMatch(/@nichols\/core\/lane-router/);
    expect(c).not.toMatch(/briefing-actions|briefing-auto|@nichols\/ai|@anthropic-ai|openai/i);
    expect(c).not.toMatch(/getLaneClient|getLaneJobClient|requireLane|requireRole/); // version 1 group files hold no company client; per-company loaders open their company themselves
  });

  it.each(groupFiles.map((f) => [relative(WEB, f), f] as const))("%s: reads no lane or group from the URL, a form, a cookie or storage, and keeps no client state", (_n, f) => {
    const c = code(f);
    expect(c).not.toMatch(/\bparams\b/);
    expect(c).not.toMatch(/searchParams|useSearchParams|formData|FormData|cookies\s*\(|document\.cookie/);
    expect(c).not.toMatch(/sessionStorage|localStorage/);
  });

  it.each(groupFiles.map((f) => [relative(WEB, f), f] as const))("%s: no string cache key, and no log line that carries the group name or a setting value", (_n, f) => {
    const c = code(f);
    expect(c).not.toMatch(/\bcache\s*\(\s*["'`]/); // React cache() takes a function: its key is the argument values, which are never the group
    for (const m of c.matchAll(/console\.\w+\(([^)]*)\)/g)) {
      expect(m[1] ?? "", "a log line carries lane ids and variable NAMES only").not.toMatch(/\.name\b|\bname\b|setting\.|\.lanes\b|subject|sender|title/);
    }
  });
});

describe("version 1 writes nothing", () => {
  it("no server action under app/group", () => {
    for (const f of walk(join(WEB, "app", "group")).filter((p) => /\.tsx?$/.test(p))) {
      expect(readFileSync(f, "utf8"), relative(WEB, f)).not.toMatch(/^\s*["']use server["']/m);
      expect(strip(readFileSync(f, "utf8")), relative(WEB, f)).not.toMatch(/["']use server["']/);
    }
  });
});
