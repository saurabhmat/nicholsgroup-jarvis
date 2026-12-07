// Static rules for the Tasks view (T-379): Monday text is untrusted data (rule 9) and the view is read-only (no external write, rule 5).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB = fileURLToPath(new URL("../", import.meta.url));
const dir = join(WEB, "components/tasks");
const files = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(d, e.name)] : []));
const view = files(dir);
const pages = [join(WEB, "app/group/projects/page.tsx"), join(WEB, "components/group-tasks-page.tsx"), ...view.filter((f) => f.endsWith("company-tasks-page.tsx"))];
const text = (f: string) => readFileSync(f, "utf8");

describe("the Tasks view", () => {
  it("finds its files", () => {
    expect(view.length).toBeGreaterThan(8);
  });
  it.each(view)("%s: no raw HTML, no browser storage, no eval", (f) => {
    const s = text(f);
    expect(s).not.toMatch(/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML/);
    expect(s).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    expect(s).not.toMatch(/\beval\(|new Function\(/);
  });
  it.each(view)("%s: connector and approvals modules only as types", (f) => {
    for (const m of text(f).matchAll(/^import\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)) {
      if (/@nichols\/connectors|modules\/approvals|@nichols\/modules/.test(m[2] ?? "")) expect(m[1], `${f}: ${m[2]}`).toBeTruthy();
    }
  });
  it.each(view)("%s: every external link carries rel=noopener noreferrer", (f) => {
    const s = text(f);
    const blank = (s.match(/target="_blank"/g) ?? []).length;
    const rel = (s.match(/rel="noopener noreferrer"/g) ?? []).length;
    expect(rel).toBeGreaterThanOrEqual(blank);
  });
  it.each(pages)("%s: no connector or approvals import, no write", (f) => {
    const s = text(f);
    expect(s).not.toMatch(/from\s+["']@nichols\/(connectors|modules)/);
    expect(s).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
  });
  it("the view reads only the snapshot and updates routes with GET", () => {
    for (const f of view) expect(text(f)).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
  });
});
