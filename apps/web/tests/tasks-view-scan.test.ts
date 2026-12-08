// Static rules for the Tasks view (T-379, T-380, T-382): Monday text is untrusted data (rule 9) and nothing here writes to an external system (rule 5). The ONLY requests that are not a GET are two POSTs,
// each built by one function of lib/tasks-client.ts for one company's own route: `postPortal` (the portal's own data: ranks, task priorities, completed projects) and `postEdit` (T-382: a Monday edit sent as
// an intent; the route is the one place that reaches `runMondayEdit`).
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
const libFiles = ["lib/tasks-client.ts", "lib/tasks-view-model.ts", "lib/tasks-polling.ts", "lib/tasks-edit.ts", "lib/tasks-edit-schema.ts"].map((f) => join(WEB, f));
const SAFE_CALL = /^(safeHref|mondayBoardHref|mondayItemHref|laneHref|unlockHref)\([^()]*\)$/;
/** A portal path written out: starts with one slash (never `//host`), no interpolation. */
const PORTAL_PATH = /^\/(?!\/)[^"'`${}]*$/;

/** The text between a `{` at `open` and its matching `}` (braces counted; good enough for JSX attribute values), or null when it never closes. */
function braced(src: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * Every link in a source whose address is not, as a WHOLE, one of: a call to a link check (`safeHref(…)`, `mondayBoardHref(…)`, `mondayItemHref(…)`, `laneHref(…)`), a constant declared as exactly such a call
 * (optionally `cond ? call : null`), or a portal path literal. Anything mixed (`safeHref(a) ?? item.url`), concatenated, protocol-relative (`//host`), unreadable, or spread onto `<a>` / `<Link>` is reported.
 */
export function unsafeHrefs(src: string): string[] {
  const bad: string[] = [];
  const declaredSafe = (name: string): boolean => {
    const decl = new RegExp(`\\bconst\\s+${name.replace(/\$/g, "\\$")}\\s*=\\s*([^;]*);`).exec(src);
    if (!decl) return false;
    const value = (decl[1] ?? "").trim();
    const ternary = /^[\w$.!\s]+\?\s*(.+?)\s*:\s*null$/.exec(value);
    return SAFE_CALL.test(ternary ? (ternary[1] ?? "") : value);
  };
  // The JSX attribute form `href=…` (formatted code has no space there; `const href = …` is a declaration, read by `declaredSafe`).
  for (const m of src.matchAll(/\bhref=/g)) {
    const at = (m.index ?? 0) + m[0].length;
    const shown = src.slice(m.index ?? 0, at + 60).split("\n")[0] ?? "";
    if (src[at] === '"' || src[at] === "'") {
      const end = src.indexOf(src[at] as string, at + 1);
      if (end === -1 || !PORTAL_PATH.test(src.slice(at + 1, end))) bad.push(shown);
      continue;
    }
    const expr = src[at] === "{" ? braced(src, at)?.trim() : undefined;
    if (expr === undefined) {
      bad.push(shown);
      continue;
    }
    const quoted = /^(["'])(.*)\1$/.exec(expr);
    if (quoted ? PORTAL_PATH.test(quoted[2] ?? "") : SAFE_CALL.test(expr) || (/^[A-Za-z_$][\w$]*$/.test(expr) && declaredSafe(expr))) continue;
    bad.push(shown);
  }
  // A spread could carry an `href` the check above cannot see.
  for (const m of src.matchAll(/<(a|Link)\b[^>]*\{\.\.\./g)) bad.push(m[0].slice(0, 60));
  return bad;
}

/**
 * The imports of a view or helper file that reach connector, approvals or module code (C7). The REAL specifiers are pinned: the only approvals import is the plain `@nichols/approvals/monday-intent`; the only
 * connectors imports are the plain `@nichols/connectors/monday-pure` (types only) and `@nichols/connectors/monday-write-pure`. Any other `@nichols/approvals...`, `@nichols/connectors...` or `@nichols/modules...` fails.
 */
export function badImports(src: string): string[] {
  const bad: string[] = [];
  const found: { spec: string; typeOnly: boolean }[] = [];
  for (const m of src.matchAll(/^(?:import|export)\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)) found.push({ spec: m[2] ?? "", typeOnly: m[1] !== undefined });
  // A side-effect import, a dynamic import and a require reach the same code.
  for (const m of src.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) found.push({ spec: m[1] ?? "", typeOnly: false });
  for (const m of src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) found.push({ spec: m[1] ?? "", typeOnly: false });
  for (const m of src.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) found.push({ spec: m[1] ?? "", typeOnly: false });
  for (const { spec, typeOnly } of found) {
    // The package names, and a relative path that walks into the packages' own files.
    if (!/^@nichols\/(?:approvals|connectors|modules)(?:\/|$)/.test(spec) && !/modules\/approvals/.test(spec) && !/(?:^|\/)packages\/(?:connectors|modules)(?:\/|$)/.test(spec)) continue;
    if (spec === "@nichols/approvals/monday-intent" || spec === "@nichols/connectors/monday-write-pure") continue;
    if (spec === "@nichols/connectors/monday-pure" && typeOnly) continue;
    bad.push(spec);
  }
  return bad;
}

describe("the import check pins the real specifiers (negative controls)", () => {
  it("allows the two plain approvals / connectors modules and nothing else", () => {
    expect(badImports('import { mondayIntentSchema } from "@nichols/approvals/monday-intent";')).toEqual([]);
    expect(badImports('import type { MondayBoard } from "@nichols/connectors/monday-pure";')).toEqual([]);
    expect(badImports('import { x } from "@nichols/connectors/monday-write-pure";')).toEqual([]);
    expect(badImports('import { x } from "@nichols/connectors/monday-pure";')).toEqual(["@nichols/connectors/monday-pure"]);
    expect(badImports('import { runMondayEdit } from "@nichols/approvals/wire";')).toEqual(["@nichols/approvals/wire"]);
    expect(badImports('import type { T } from "@nichols/approvals/server";')).toEqual(["@nichols/approvals/server"]);
    expect(badImports('import { c } from "@nichols/connectors";')).toEqual(["@nichols/connectors"]);
    expect(badImports('import { c } from "@nichols/connectors/write";')).toEqual(["@nichols/connectors/write"]);
    expect(badImports('import { c } from "@nichols/modules/approvals";')).toEqual(["@nichols/modules/approvals"]);
    expect(badImports('export { runMondayEdit } from "@nichols/approvals/wire";')).toEqual(["@nichols/approvals/wire"]);
    expect(badImports('import { x } from "@nichols/core/auth";')).toEqual([]);
  });
  it("also catches a dynamic import, a require, a side-effect import and a relative path into the packages", () => {
    expect(badImports('const m = await import("@nichols/approvals/wire");')).toEqual(["@nichols/approvals/wire"]);
    expect(badImports("const m = require('@nichols/connectors/write');")).toEqual(["@nichols/connectors/write"]);
    expect(badImports('import "@nichols/connectors/write";')).toEqual(["@nichols/connectors/write"]);
    expect(badImports('import { x } from "../../../../packages/connectors/src/monday/writer";')).toEqual(["../../../../packages/connectors/src/monday/writer"]);
    expect(badImports('const m = await import("../../packages/modules/approvals/src/server");')).toEqual(["../../packages/modules/approvals/src/server"]);
    expect(badImports('const m = await import("@nichols/approvals/monday-intent");')).toEqual([]);
    expect(badImports('import "./local-styles.css";')).toEqual([]);
  });
});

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
    expect(badImports(text(f)), f).toEqual([]);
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
      expect(badImports(s), f).toEqual([]);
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
    expect(unsafeHrefs("const h = b ? mondayBoardHref(b.url) : null; <a href={h}>x</a>")).toEqual([]);
    // Mixed, concatenated, nested, protocol-relative and spread forms are all reported.
    expect(unsafeHrefs("<a href={safeHref(a) ?? item.url}>x</a>")).toHaveLength(1);
    expect(unsafeHrefs("const h = safeHref(u) ?? item.url; <a href={h}>x</a>")).toHaveLength(1);
    expect(unsafeHrefs('<a href={"https://" + x}>x</a>')).toHaveLength(1);
    expect(unsafeHrefs("<a href={item.url ?? `${x}`}>x</a>")).toHaveLength(1);
    expect(unsafeHrefs("<a href={f({ a })}>x</a>")).toHaveLength(1);
    expect(unsafeHrefs('<a href="//evil.test">x</a>')).toHaveLength(1);
    expect(unsafeHrefs('<a href={"/" + text}>x</a>')).toHaveLength(1);
    expect(unsafeHrefs('<a href={"//evil.test"}>x</a>')).toHaveLength(1);
    expect(unsafeHrefs("<a {...linkProps}>x</a>")).toHaveLength(1);
    expect(unsafeHrefs("<Link {...rest} />")).toHaveLength(1);
  });
  it("the components make no request of their own: every call goes through lib/tasks-client.ts", () => {
    for (const f of view) expect(text(f), f).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|method:\s*["'](POST|PUT|PATCH|DELETE)["']/);
  });
  it("the ONLY requests that are not a GET, in the components and the lib files, are two POSTs built by two functions in lib/tasks-client.ts: postPortal (/tasks/portal) and postEdit (/tasks/edit)", () => {
    const writes = [...view, ...libFiles].flatMap((f) => [...text(f).matchAll(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/g)].map(() => f));
    expect(writes).toEqual([join(WEB, "lib/tasks-client.ts"), join(WEB, "lib/tasks-client.ts")]);
    const client = text(join(WEB, "lib/tasks-client.ts"));
    // T-382: postEdit: the code is validated first, the path is built from the code and the fixed word `edit`, same origin credentials, one fetch (the retry after a lost answer calls the same function again), no other target
    const edit = /export async function postEdit\([^)]*\)[^{]*\{([\s\S]*?)\n\}\n/.exec(client);
    expect(edit, "postEdit exists").not.toBeNull();
    const editBody = edit?.[1] ?? "";
    expect(editBody).toMatch(/if \(!LANE\.test\(code\) \|\| intents\.length === 0\) return/);
    expect(editBody.match(/\bfetch\(/g)).toHaveLength(1);
    expect(editBody).toMatch(/fetch\(`\/api\/lanes\/\$\{encodeURIComponent\(code\)\}\/tasks\/edit`, \{/);
    expect(editBody).toMatch(/method: "POST"/);
    expect(editBody).toMatch(/credentials: "same-origin"/);
    expect(editBody).toMatch(/JSON\.stringify\(\{ intents \}\)/);
    expect(editBody.indexOf("LANE.test")).toBeLessThan(editBody.indexOf("fetch("));
    // the function that holds it: the code is validated first, the path is built from the code and fixed words only, same origin credentials, no other target
    const fn = /export async function postPortal\([^)]*\)[^{]*\{([\s\S]*?)\n\}\n/.exec(client);
    expect(fn, "postPortal exists").not.toBeNull();
    const body = fn?.[1] ?? "";
    expect(body).toMatch(/if \(!LANE\.test\(code\)\) return/);
    expect(body.match(/\bfetch\(/g)).toHaveLength(1);
    expect(body).toMatch(/fetch\(`\/api\/lanes\/\$\{encodeURIComponent\(code\)\}\/tasks\/portal`, \{/);
    expect(body).toMatch(/method: "POST"/);
    expect(body).toMatch(/credentials: "same-origin"/);
    expect(body.indexOf("LANE.test")).toBeLessThan(body.indexOf("fetch("));
    expect(client.match(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/g)).toHaveLength(2);
    // every other request of the client is a GET to the snapshot or updates route of the company named by a checked code
    const targets = [...client.matchAll(/fetch\(`([^`]*)/g)].map((m) => (m[1] ?? "").replace(/\$\{qs \? $/, ""));
    expect(targets).toHaveLength(4);
    for (const t of targets) expect(t, t).toMatch(/^\/api\/lanes\/\$\{encodeURIComponent\(code\)\}\/tasks\/(snapshot|updates\?item=\$\{encodeURIComponent\(itemId\)\}|portal|edit)(\$\{qs \? )?$|^\/api\/lanes\/\$\{encodeURIComponent\(code\)\}\/tasks\/updates\?item=\$\{encodeURIComponent\(itemId\)\}$/);
  });
  /** Problems of the client file against the write rules: exactly two literal POSTs, no non-literal method, every fetch aimed at one of the company's own task routes. */
  const writeProblems = (src: string): string[] => {
    const bad: string[] = [];
    if ((src.match(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/g) ?? []).length !== 2) bad.push("not exactly two writes");
    if (/\bmethod\s*:\s*(?=[^\s"'])/.test(src)) bad.push("method that is not a literal");
    for (const m of src.matchAll(/fetch\(`([^`]*)/g)) if (!/^\/api\/lanes\/\$\{encodeURIComponent\(code\)\}\/tasks\/(snapshot|updates|portal|edit)/.test(m[1] ?? "")) bad.push(`fetch target ${m[1] ?? ""}`);
    return bad;
  };
  it("the write rules hold for the real client and catch a third POST builder, another path and a method that is not a literal (negative controls)", () => {
    const client = text(join(WEB, "lib/tasks-client.ts"));
    expect(writeProblems(client)).toEqual([]);
    expect(writeProblems(`${client}\nasync function postThird() { return fetch(\`/api/lanes/\${encodeURIComponent(code)}/tasks/portal\`, { method: "POST" }); }`)).toContain("not exactly two writes");
    expect(writeProblems(client.replace("/tasks/edit`, {", "/tasks/other`, {"))).toEqual(expect.arrayContaining([expect.stringContaining("fetch target")]));
    expect(writeProblems(client.replace('method: "POST"', "method: verb"))).toEqual(expect.arrayContaining(["method that is not a literal"]));
  });
  /** Problems of one source against the request rules of S-L4. */
  const requestProblems = (src: string): string[] => {
    const bad: string[] = [];
    if (/\bnew Request\(/.test(src)) bad.push("new Request(");
    for (const m of src.matchAll(/\bfetch\s*\(\s*(.)/g)) if (m[1] !== "`" || !/\bfetch\s*\(\s*`\/api\/lanes\//.test(src.slice(m.index ?? 0, (m.index ?? 0) + 40))) bad.push(`fetch( with another first argument`);
    // R-L: every other way to send a request or to reach fetch
    if (/\bsendBeacon\b/.test(src)) bad.push("sendBeacon");
    if (/\bXMLHttpRequest\b/.test(src)) bad.push("XMLHttpRequest");
    if (/\.\s*method\s*=(?!=)/.test(src)) bad.push(".method =");
    if (/<form\b[^>]*\bmethod\b/i.test(src)) bad.push("<form method");
    if (/\b(window|globalThis|self)\s*\.\s*fetch\b|\bfetch\s*(\?\.\s*\(|\.\s*(call|apply|bind)\b)|\[\s*["']fetch["']\s*\]/.test(src)) bad.push("fetch reached by another name");
    for (const m of src.matchAll(/\bmethod\s*:\s*(.)/g)) if (m[1] !== '"' && m[1] !== "'") bad.push("method: that is not a string literal");
    return bad;
  };
  it("S-L4: no `new Request(`, every fetch( starts with a /api/lanes/ template, every method: is a string literal (in the components and the lib files)", () => {
    for (const f of [...view, ...libFiles]) expect(requestProblems(text(f)), f).toEqual([]);
  });
  it("S-L4 negative controls: each way round the rule is seen", () => {
    expect(requestProblems("new Request(url)")).toHaveLength(1);
    expect(requestProblems("fetch(url, {})")).toHaveLength(1);
    expect(requestProblems('fetch("/api/lanes/AAA")')).toHaveLength(1);
    expect(requestProblems("fetch(`/other/${x}`)")).toHaveLength(1);
    expect(requestProblems("fetch(`/api/lanes/${c}/tasks/portal`, { method: verb })")).toHaveLength(1);
    expect(requestProblems('fetch(`/api/lanes/${c}/tasks/portal`, { method: "POST" })')).toEqual([]);
  });
  it("R-L negative controls: other ways to send a request are seen, the allowed form is not", () => {
    expect(requestProblems("fetch (url)")).toHaveLength(1);
    expect(requestProblems("fetch\n(url)")).toHaveLength(1);
    expect(requestProblems("navigator.sendBeacon(u, d)")).toHaveLength(1);
    expect(requestProblems("new XMLHttpRequest()")).toHaveLength(1);
    expect(requestProblems("init.method = verb")).toHaveLength(1);
    expect(requestProblems('<form method="post" action="/x">')).toHaveLength(1);
    expect(requestProblems("<form\n  method='post'>")).toHaveLength(1);
    expect(requestProblems("window.fetch(`/api/lanes/${c}/x`)")).toHaveLength(1);
    expect(requestProblems("fetch.call(null, u)")).toHaveLength(1);
    expect(requestProblems('globalThis["fetch"](u)')).toHaveLength(1);
    expect(requestProblems("if (a.method === b) {}")).toEqual([]);
    expect(requestProblems("<form onSubmit={x}>")).toEqual([]);
  });
  it("negative control: a second POST or a path outside the three routes would be seen", () => {
    const sample = 'fetch(`/api/other`, { method: "POST" }); fetch(url, { method: "DELETE" });';
    expect([...sample.matchAll(/method:\s*["'](POST|PUT|PATCH|DELETE)["']/g)]).toHaveLength(2);
  });
});
