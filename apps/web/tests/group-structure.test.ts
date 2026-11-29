// T-306 (spec 13.3, 13.4, 16 test 19), strengthened after review. The group view is a way of looking, never a permission, and it stores nothing. Every group file is scanned:
//   * group files issue no query of their own: no `.rpc(` / `.from(` / `.schema(` (dot or bracket form), no lane router, briefing or AI import, no company client or role guard
//     (the allow-list below is empty);
//   * nothing reads a lane code or a group from the URL, a form, a cookie, headers or storage (`params`, `searchParams`, `useParams`, `usePathname`, `next/headers`, ...);
//   * no route handler and no server action (nor an import of one) under app/group; no dynamic import with a computed argument;
//   * no cache key, storage key or log field carrying the word group, and no log line carrying a name, a setting or mail text.
// The scanner is string-aware (a comment marker inside a string does not hide code) and is itself tested against a list of bad samples below. The files scanned are found by
// walking apps/web/lib and apps/web/components recursively (files AND directories whose name starts with `group`) and everything under app/group.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { groupPagePaths } from "@nichols/ui";

const WEB = resolve(__dirname, "..");

// ---------------------------------------------------------------- allow-lists (named; empty on purpose)

/** Files that may read one of the URL / request tokens (for example `searchParams`), by repo-relative-to-apps/web path, with the tokens they may use. Empty: a later task adds a file here together with its reason. */
export const REQUEST_TOKEN_ALLOW: Readonly<Record<string, readonly string[]>> = {};
/**
 * Files that may open a company (`requireLane`, `requireRole`, `getLaneClient`, `getLaneJobClient`). Empty today. A later task may add a per-company loader file here ONLY together with a
 * fake-loader test that proves each loader is called once per member with exactly the members' lane ids (spec 13.3), never "group", an array or undefined.
 */
export const COMPANY_OPENER_ALLOW: readonly string[] = [];

// ---------------------------------------------------------------- the scanner

/** Removes comments, keeping strings and template literals intact (and scanning `${...}` inside templates as code), so a `/*` inside a string cannot hide code. */
export function stripComments(text: string): string {
  let out = "";
  let i = 0;
  const stack: ("code-brace" | "template")[] = []; // template literals nested in ${}
  type Mode = "code" | "template";
  let mode: Mode = "code";
  while (i < text.length) {
    const c = text.charAt(i);
    const n = text.charAt(i + 1);
    if (mode === "code") {
      if (c === "/" && n === "/") {
        while (i < text.length && text.charAt(i) !== "\n") i++;
      } else if (c === "/" && n === "*") {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? text.length : end + 2;
        out += " ";
      } else if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < text.length && text.charAt(j) !== c && text.charAt(j) !== "\n") j += text.charAt(j) === "\\" ? 2 : 1;
        out += text.slice(i, j + 1);
        i = j + 1;
      } else if (c === "`") {
        mode = "template";
        out += c;
        i++;
      } else if (c === "{") {
        stack.push("code-brace");
        out += c;
        i++;
      } else if (c === "}") {
        if (stack.length > 0 && stack[stack.length - 1] === "code-brace") stack.pop();
        else if (stack.length > 0 && stack[stack.length - 1] === "template") {
          stack.pop();
          mode = "template";
        }
        out += c;
        i++;
      } else {
        out += c;
        i++;
      }
    } else {
      // template text
      if (c === "\\") {
        out += text.slice(i, i + 2);
        i += 2;
      } else if (c === "`") {
        mode = "code";
        out += c;
        i++;
      } else if (c === "$" && n === "{") {
        stack.push("template");
        mode = "code";
        out += "${";
        i += 2;
      } else {
        out += c;
        i++;
      }
    }
  }
  return out;
}

const REQUEST_TOKENS: readonly [string, RegExp][] = [
  ["useParams", /\buseParams\b/],
  ["usePathname", /\busePathname\b/],
  ["useSearchParams", /\buseSearchParams\b/],
  ["useSelectedLayoutSegment", /\buseSelectedLayoutSegments?\b/],
  ["nextUrl", /\bnextUrl\b/],
  ["window.location", /\bwindow\s*\.\s*location\b/],
  ["document.cookie", /\bdocument\s*\.\s*cookie\b/],
  ["localStorage", /\blocalStorage\b/],
  ["sessionStorage", /\bsessionStorage\b/],
  ["searchParams", /\bsearchParams\b/],
  ["params", /\bparams\b/],
  ["formData", /\bformData\b/i],
  ["cookies(", /\bcookies\s*\(/],
  ["headers(", /\bheaders\s*\(/],
];
const BANNED_IMPORT = /^(?:next\/headers|@nichols\/core\/lane-router(?:\/.*)?|.*-actions(?:\.[a-z]+)?|.*briefing-auto(?:\.[a-z]+)?|@nichols\/ai(?:\/.*)?|@anthropic-ai\/.*|openai(?:\/.*)?)$/i;
const COMPANY_OPENERS = /\b(requireLane|requireRole|getLaneClient|getLaneJobClient)\b/;

/** Balanced-parenthesis argument text of every `console.x(` call. */
function consoleCalls(code: string): string[] {
  const out: string[] = [];
  const re = /\bconsole\s*\.\s*\w+\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    let depth = 1;
    let i = re.lastIndex;
    let quote = "";
    for (; i < code.length && depth > 0; i++) {
      const c = code.charAt(i);
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = "";
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    out.push(code.slice(re.lastIndex, i - 1));
  }
  return out;
}

/** Every rule that a group file's source breaks (empty = clean). `rel` is the path relative to apps/web. */
export function scanGroupSource(rel: string, source: string): string[] {
  const v: string[] = [];
  const code = stripComments(source);
  if (/\.\s*(rpc|from|schema)\s*\(/.test(code)) v.push("direct database call (.rpc/.from/.schema)");
  if (/\[\s*["'`](from|rpc|schema)["'`]\s*\]/.test(code)) v.push("bracket access to from/rpc/schema");
  for (const m of code.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) if (!/^["'][^"']*["']$/.test((m[1] ?? "").trim())) v.push("import() with a computed argument");
  for (const m of code.matchAll(/\brequire\s*\(\s*([^)]*)\)/g)) if (!/^["'][^"']*["']$/.test((m[1] ?? "").trim())) v.push("require() with a computed argument");
  const specs = [...code.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g), ...code.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "");
  for (const s of specs) if (BANNED_IMPORT.test(s)) v.push(`banned import ${s}`);
  const allowed = REQUEST_TOKEN_ALLOW[rel] ?? [];
  for (const [name, re] of REQUEST_TOKENS) if (re.test(code) && !allowed.includes(name)) v.push(`request or storage token ${name}`);
  if (/^\s*["']use server["']/m.test(code) || /["']use server["']/.test(code)) v.push("use server");
  if (COMPANY_OPENERS.test(code) && !COMPANY_OPENER_ALLOW.includes(rel)) v.push("opens a company (requireLane/requireRole/getLaneClient)");
  if (/\b(unstable_cache|revalidateTag|revalidatePath|cacheTag)\b/.test(code)) v.push("Next cache API");
  // A cache key or storage key carrying the word group: a string literal argument of cache(...) / a key-ish call.
  for (const m of code.matchAll(/\b(?:cache|setItem|getItem|removeItem|cacheKey|key)\s*\(\s*(["'`][^"'`]*["'`])/g)) if (/group/i.test(m[1] ?? "")) v.push("a key containing group");
  if (/\bcache\s*\(\s*["'`]/.test(code)) v.push("string cache key");
  for (const call of consoleCalls(code)) {
    const args = call.replace(/^\s*[`"']\[group\]/, "`"); // the mandated `[group]` prefix is the only place the word may appear
    if (/group/i.test(args)) v.push("log line with the word group");
    if (/\.name\b|\bname\b|\bsetting\s*[.\[]|\.lanes\b|subject|sender|title|\.message\b/.test(args)) v.push("log line with a name, setting or text");
  }
  return v;
}

const EXT = /\.(ts|tsx|js|mjs)$/;
const isTest = (n: string) => /\.test\.(ts|tsx|js|mjs)$/.test(n) || /\.spec\.(ts|tsx|js|mjs)$/.test(n);
/** Whether a path relative to apps/web is a group file: anything under app/group, or any file below lib or components with `group` at the start of a file OR directory name. */
export function isGroupPath(rel: string): boolean {
  const parts = rel.split("/");
  if (!EXT.test(rel) || isTest(parts[parts.length - 1] ?? "")) return false;
  if (rel.startsWith("app/group/")) return true;
  if (parts[0] !== "lib" && parts[0] !== "components") return false;
  return parts.slice(1).some((p) => p.startsWith("group"));
}
/** Rules about a group file's path alone (a route handler under app/group). */
export function pathViolations(rel: string): string[] {
  return rel.startsWith("app/group/") && /(^|\/)route\.(ts|tsx|js|mjs)$/.test(rel) ? ["route handler under app/group"] : [];
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : [f];
  });
}
const rels = (dir: string) => walk(join(WEB, dir)).map((f) => relative(WEB, f).split(sep).join("/"));
const groupFiles = [...rels("lib"), ...rels("components"), ...rels("app/group")].filter((r) => isGroupPath(r) || r.startsWith("app/group/"));

// ---------------------------------------------------------------- tests of the scanner itself

describe("the scanner catches each known evasion", () => {
  const BAD: [string, string, string][] = [
    ["useParams()", "lib/group-x.ts", 'import { useParams } from "next/navigation";\nexport const f = () => useParams();'],
    ["usePathname()", "components/group-x.tsx", '"use client";\nimport { usePathname } from "next/navigation";\nexport const f = () => usePathname();'],
    ["(await headers()).get", "lib/group-x.ts", 'import { headers } from "next/headers";\nexport const f = async () => (await headers()).get("x-lane");'],
    ["an aliased cookies import", "lib/group-x.ts", 'import { cookies as c } from "next/headers";\nexport const f = async () => (await c()).get("lane");'],
    ["a route.ts POST", "app/group/api/route.ts", "export async function POST() { return new Response(); }"],
    ["an imported news-actions", "app/group/page.tsx", 'import { refresh } from "../[laneId]/news-actions";\nexport default refresh;'],
    ['client["from"]("t")', "lib/group-x.ts", 'export const f = (client: any) => client["from"]("t");'],
    ["a computed dynamic import", "lib/group-x.ts", 'export const f = (n: string) => import("./" + n);'],
    ["a call hidden by a comment marker inside a string", "lib/group-x.ts", 'const s = "/*";\nexport const f = (client: any) => client.from("t");\nconst t = "*/";'],
    ["a call hidden by a marker inside a template expression", "lib/group-x.ts", 'export const f = (client: any) => `/* ${client.rpc("x")} */`;'],
    ["a file in components/group/x.tsx", "components/group/x.tsx", 'export const X = (c: any) => c.from("t");'],
    ["searchParams as a prop", "app/group/page.tsx", "export default async function P({ searchParams }: { searchParams: Promise<unknown> }) { return null; }"],
    ["params as a prop", "app/group/page.tsx", "export default async function P({ params }: { params: Promise<unknown> }) { return null; }"],
    ["a server action", "app/group/x.ts", '"use server";\nexport async function a() {}'],
    ["the lane router import", "lib/group-x.ts", 'import { getLaneClient } from "@nichols/core/lane-router";'],
    ["a company opener", "lib/group-x.ts", "export const f = (g: any) => g.requireLane('AA');"],
    ["a log line with a multi-argument call and a name", "lib/group-x.ts", "console.warn(`x ${a(b)}`, group.name);"],
    ["a string cache key with group", "lib/group-x.ts", 'import { cache } from "react";\nexport const f = cache("group-lanes");'],
    ["a storage key with group", "lib/group-x.ts", 'export const f = () => window.localStorage.setItem("group-open", "1");'],
    ["document.cookie", "lib/group-x.ts", "export const f = () => document.cookie;"],
  ];
  it.each(BAD)("%s", (_n, rel, source) => {
    const found = [...pathViolations(rel), ...(isGroupPath(rel) || rel.startsWith("app/group/") ? scanGroupSource(rel, source) : ["not recognised as a group file"])];
    expect(found.length, `${rel} should be caught`).toBeGreaterThan(0);
  });

  it("recognises group paths by file or directory name, at any depth, with every code extension", () => {
    for (const p of ["lib/group-a.ts", "lib/group/b.ts", "lib/x/group-c.mjs", "components/group/x.tsx", "components/deep/groupy/y.js", "app/group/page.tsx", "app/group/[...rest]/page.tsx"]) expect(isGroupPath(p), p).toBe(true);
    for (const p of ["lib/groupless.test.ts", "lib/lanes.ts", "components/home.tsx", "lib/group-a.md", "app/[laneId]/page.tsx"]) expect(isGroupPath(p), p).toBe(false);
  });

  it("does not flag clean group code, the mandated log prefix or comments that mention the rules", () => {
    const ok = '// no .from( here, and "use server" is not used\n/* client.rpc("x") */\nimport { redirect } from "next/navigation";\nexport const f = () => { console.warn(`[group] section unavailable ${laneId}`); redirect("/"); };';
    expect(scanGroupSource("lib/group-ok.ts", ok)).toEqual([]);
  });

  it("the string-aware stripper keeps code after a string with a comment marker, and removes real comments", () => {
    expect(stripComments('const a = "/*"; x.from("t"); // gone\n/* gone */ y();')).toContain('x.from("t")');
    expect(stripComments("a(); // tail\nb(); /* x\ny */ c();")).not.toMatch(/tail|\bx\b/);
  });
});

// ---------------------------------------------------------------- the real files

describe("group files issue no query themselves and read nothing from the request", () => {
  it("the walk found the group files (a rename cannot silently empty it)", () => {
    for (const n of ["lib/group-lanes.ts", "lib/group-page.ts", "lib/group-setting.ts", "app/group/layout.tsx", "app/group/page.tsx", "app/group/more/page.tsx", "app/group/contacts/page.tsx", "app/group/[...rest]/page.tsx"]) expect(groupFiles, n).toContain(n);
  });

  it.each(groupFiles.map((r) => [r] as const))("%s breaks no rule", (rel) => {
    expect([...pathViolations(rel), ...scanGroupSource(rel, readFileSync(join(WEB, rel), "utf8"))]).toEqual([]);
  });

  it("no route handler or other non-page code file hides under app/group (every file there is scanned above)", () => {
    expect(walk(join(WEB, "app/group")).filter((f) => /(^|\/)route\.[a-z]+$/.test(f))).toEqual([]);
  });
});

describe("company openers", () => {
  it("no group file opens a company (the allow-list is empty; a later per-company loader file is added there with a fake-loader test)", () => {
    expect(COMPANY_OPENER_ALLOW).toEqual([]);
    for (const rel of groupFiles) expect(COMPANY_OPENERS.test(stripComments(readFileSync(join(WEB, rel), "utf8"))), rel).toBe(false);
  });
});

describe("version 1 writes nothing", () => {
  it("no server action under app/group", () => {
    for (const rel of rels("app/group")) expect(readFileSync(join(WEB, rel), "utf8"), rel).not.toMatch(/["']use server["']/);
  });
});

describe("pages, loading boundaries and the proxy's list cannot drift", () => {
  const pages = rels("app/group").filter((r) => r.endsWith("/page.tsx"));
  const urlOf = (r: string) => "/" + r.replace(/^app\//, "").replace(/\/page\.tsx$/, "");
  const real = pages.filter((r) => !r.includes("[...rest]"));

  it("every allowed group path has a page, and every page (but the catch-all) is on the allowed list", () => {
    expect(real.map(urlOf).sort()).toEqual([...groupPagePaths()].sort());
  });
  it("the only other page is the catch-all that answers 404", () => {
    expect(pages.filter((r) => r.includes("[...rest]"))).toEqual(["app/group/[...rest]/page.tsx"]);
    const src = stripComments(readFileSync(join(WEB, "app/group/[...rest]/page.tsx"), "utf8"));
    expect(src.indexOf("loadGroup(")).toBeGreaterThan(-1);
    expect(src.indexOf("notFound(")).toBeGreaterThan(src.indexOf("loadGroup("));
  });
  it("every group page (except the catch-all) has a sibling loading.tsx", () => {
    for (const r of real) expect(existsSync(join(WEB, r.replace(/page\.tsx$/, "loading.tsx"))), r).toBe(true);
  });
});
