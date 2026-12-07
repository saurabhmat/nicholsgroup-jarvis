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
const libFiles = ["lib/tasks-client.ts", "lib/tasks-view-model.ts", "lib/tasks-polling.ts"].map((f) => join(WEB, f));
const SAFE_SOURCE = /\b(safeHref|mondayBoardHref|mondayItemHref|laneHref)\(/;

/** Every `href=` in a source whose value does not come from a link check (safeHref, mondayBoardHref, mondayItemHref), a portal path literal or `laneHref(`. */
export function unsafeHrefs(src: string): string[] {
  const bad: string[] = [];
  for (const m of src.matchAll(/\bhref=(\{([^{}]*)\}|"([^"]*)")/g)) {
    const literal = m[3];
    const expr = (m[2] ?? "").trim();
    if (literal !== undefined) {
      if (!literal.startsWith("/")) bad.push(m[0]);
    } else if (/^["'`]\//.test(expr) || SAFE_SOURCE.test(expr)) continue;
    else if (/^[A-Za-z_$][\w$]*$/.test(expr) && new RegExp(`\\bconst\\s+${expr.replace(/\$/g, "\\$")}\\s*=[^;]*\\b(safeHref|mondayBoardHref|mondayItemHref)\\(`).test(src)) continue;
    else bad.push(m[0]);
  }
  return bad;
}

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
  it("the helper files obey the same rules: no storage, raw HTML, window.open, writes or connector values", () => {
    for (const f of libFiles) {
      const s = text(f);
      expect(s, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|localStorage|sessionStorage|indexedDB|document\.cookie|window\.open|\beval\(/);
      expect(s, f).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
      for (const m of s.matchAll(/^import\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)) {
        if (/@nichols\/connectors|modules\/approvals|@nichols\/modules/.test(m[2] ?? "")) expect(m[1], `${f}: ${m[2]}`).toBeTruthy();
      }
    }
  });
  it("the components do not call window.open", () => {
    for (const f of view) expect(text(f), f).not.toMatch(/window\.open/);
  });
  it.each(view)("%s: every href comes from a link check or is a portal path", (f) => {
    expect(unsafeHrefs(text(f)), f).toEqual([]);
  });
  it("negative control: the matcher flags an address taken straight from Monday", () => {
    expect(unsafeHrefs("<a href={item.url}>x</a>")).toHaveLength(1);
    expect(unsafeHrefs('<a href="https://evil.test">x</a>')).toHaveLength(1);
    expect(unsafeHrefs("const h = item.url; <a href={h}>x</a>")).toHaveLength(1);
    expect(unsafeHrefs("const h = safeHref(u); <a href={h}>x</a>")).toEqual([]);
    expect(unsafeHrefs("<a href={mondayBoardHref(b.url)}>x</a>")).toEqual([]);
    expect(unsafeHrefs('<Link href="/group/projects">x</Link>')).toEqual([]);
  });
  it("the view reads only the snapshot and updates routes with GET", () => {
    for (const f of view) expect(text(f)).not.toMatch(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
  });
});
