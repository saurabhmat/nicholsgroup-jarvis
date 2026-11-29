// T-306 (spec 13.3, 13.4, 16 test 19), strengthened after review. The group view is a way of looking, never a permission, and it stores nothing. Every group file is scanned:
//   * group files issue no query of their own: no `.rpc(` / `.from(` / `.schema(` (dot or bracket form), no lane router, briefing or AI import, no company client or role guard
//     (the allow-list below is empty);
//   * nothing reads a lane code or a group from the URL, a form, a cookie, headers or storage (`params`, `searchParams`, `useParams`, `usePathname`, `next/headers`, ...);
//   * no route handler and no server action (nor an import of one) under app/group; no dynamic import with a computed argument;
//   * no cache key, storage key or log field carrying the word group, and no log line carrying a name, a setting or mail text.
// Rules added in T-308 step 0: database access by property NAME (not only a call), destructuring, call/apply/bind, Reflect, a computed member name built by concatenation, fetch and
// globalThis (a named, empty allow-list), a bare `location.`; the database, opener and request-token rules also run on the RAW text (a regex literal or JSX text holding `//` or `/*`
// can fool the comment stripper, so comments that mention a banned word are flagged too: keep group comments free of them); the imports of a group file are resolved and one that starts with
// "use server" fails; the fake-loader proof (lib/group-home.test.ts) must exist whenever lib/group-home*.ts does.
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
 * Files that may open a company (`requireLane`, `requireRole`, `getLaneClient`, `getLaneJobClient`). Exactly one: the fan-out file, which has the fake-loader test (lib/group-home.test.ts) that
 * proves each loader is called once per member with exactly the members' lane ids (spec 13.3), never "group", an array or undefined. Pinned below: adding a file here is a decision, not an edit.
 */
export const COMPANY_OPENER_ALLOW: readonly string[] = ["lib/group-home.ts"];
/** Group files that may call fetch(). Empty: a group page reads stored data only and calls no URL. */
export const FETCH_ALLOW: readonly string[] = [];
/**
 * Group files that may call a per-company loader (by name), and which ones. Only the fan-out file `lib/group-home.ts` calls them (always through perLane, proved by lib/group-home.test.ts);
 * the greeting and the layout reach the person's own first name through `groupFirstName` in that file. Anything else that imports a loader fails.
 */
export const LOADER_ALLOW: Readonly<Record<string, readonly string[]>> = { "lib/group-home.ts": ["*"] };
/**
 * Group files that may import a file starting with "use server", with the file. Two entries: the layout and the iPhone More page pass the SAME sign-out action every company layout passes to the shell (signing out is not a
 * group action and writes nothing outside the session). Anything else that leads to a server action fails.
 */
export const SERVER_ACTION_IMPORT_ALLOW: Readonly<Record<string, readonly string[]>> = { "app/group/layout.tsx": ["app/sign-in/actions.ts"], "app/group/more/page.tsx": ["app/sign-in/actions.ts"] };
/** Names of the per-company loaders company Home uses. A group file other than the allowed ones may not import any of them as a value. */
export const LOADER_NAMES = ["briefingFor", "latestBriefing", "loadBriefing", "waitingCount", "homeFinanceFor", "homeFinanceDetailFor", "hasFinanceView", "loadHomeFinance", "loadHomeFinanceDetail", "laneGate", "loadLaneGate", "firstNameFor", "homeFor", "loadRunState", "lastFailureReason", "inboxFor", "calendarFor", "waitingFor"] as const;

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
  ["window.location", /\b(?:window|document|globalThis|self)\s*\.\s*location\b/],
  ["location", /(?<![.\w$])location\s*(?:\.\s*(?:href|pathname|search|hash|origin|host|hostname|assign|replace|reload)\b|\[)/],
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
  while (re.exec(code) !== null) {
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

// Typed-array, Array and Buffer `.from` are not a database call.
const NOT_DB_OWNER = String.raw`(?:Array|Buffer|[A-Za-z0-9]*Array|ArrayBuffer)`;
const DB_PROPERTY = new RegExp(String.raw`(?<!\b${NOT_DB_OWNER}\s*)\.\s*(?:rpc|from|schema)\b`);

/** The rules that run on BOTH the comment-stripped and the raw text. */
function textRules(text: string, rel: string): string[] {
  const v: string[] = [];
  if (DB_PROPERTY.test(text)) v.push("direct database access (.rpc/.from/.schema)");
  if (/\[\s*["'`](from|rpc|schema)["'`]\s*\]/.test(text)) v.push("bracket access to from/rpc/schema");
  if (/\{[^{}]*\b(?:rpc|from|schema)\b[^{}]*\}\s*=(?![=>])/.test(text)) v.push("destructuring of rpc/from/schema");
  if (/\b(?:rpc|from|schema)\s*\.\s*(?:call|apply|bind)\b/.test(text)) v.push("call/apply/bind on rpc/from/schema");
  if (/\bReflect\s*\./.test(text)) v.push("Reflect");
  if (/[\w)\]]\s*\[\s*(?:["'][^"'\n]*["']\s*\+|[^\]\n]*\+\s*["'`]|`[^`\n]*\$\{)/.test(text)) v.push("computed member name built by concatenation");
  if (/\bfetch\s*\(|\.\s*fetch\b|\[\s*["'`]fetch["'`]\s*\]|\bglobalThis\b/.test(text) && !FETCH_ALLOW.includes(rel)) v.push("fetch / globalThis");
  const allowed = REQUEST_TOKEN_ALLOW[rel] ?? [];
  for (const [name, re] of REQUEST_TOKENS) if (re.test(text) && !allowed.includes(name)) v.push(`request or storage token ${name}`);
  if (COMPANY_OPENERS.test(text) && !COMPANY_OPENER_ALLOW.includes(rel)) v.push("opens a company (requireLane/requireRole/getLaneClient)");
  return v;
}

/** Specifiers of every import / export-from / dynamic import / require with a literal argument. */
export function importSpecifiers(code: string): string[] {
  return [...code.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g), ...code.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "");
}

/** Whether a file's first statement is the "use server" directive (comments and blank lines before it do not hide it). */
export function startsWithUseServer(text: string): boolean {
  return /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*["']use server["']/.test(text);
}

const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx"];
/** Path (relative to apps/web) of a relative or `@/` import, or null for a package import. */
export function resolveSpecifier(rel: string, spec: string): string | null {
  const parts: string[] = [];
  let base: string[];
  if (spec.startsWith("@/")) base = [];
  else if (spec.startsWith("./") || spec.startsWith("../")) base = rel.split("/").slice(0, -1);
  else return null;
  for (const seg of [...base, ...spec.replace(/^@\//, "").split("/")]) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** Imports (relative or `@/`) of a group file that lead to a "use server" file. `read` returns a file's text by path relative to apps/web, or null when there is none. */
export function importedServerActionFiles(rel: string, source: string, read: (path: string) => string | null): string[] {
  const out: string[] = [];
  for (const spec of importSpecifiers(stripComments(source))) {
    const base = resolveSpecifier(rel, spec);
    if (base === null) continue;
    for (const suffix of RESOLVE_SUFFIXES) {
      const text = read(base + suffix);
      if (text === null) continue;
      if (startsWithUseServer(text)) out.push(`${base}${suffix}`);
      break;
    }
  }
  return out;
}

/** The names a source imports as values from a module path, with `import type` and inline `type` specifiers left out. */
export function importedValueNames(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\bimport\s+(?!type\b)([^;]*?)\s+from\s*["'][^"']+["']/g)) {
    for (const part of (m[1] ?? "").replace(/[{}]/g, ",").split(",")) {
      const t = part.trim();
      if (t === "" || /^type\s/.test(t)) continue;
      out.push((t.split(/\s+as\s+/)[0] ?? "").replace(/^\*\s*as\s*/, "").trim());
    }
  }
  return out;
}

/** Every rule that a group file's source breaks (empty = clean). `rel` is the path relative to apps/web. */
export function scanGroupSource(rel: string, source: string): string[] {
  const code = stripComments(source);
  // The stripper can be fooled by a regex literal or JSX text holding `//` or `/*`, so the textual rules also run on the raw source.
  const v: string[] = [...new Set([...textRules(code, rel), ...textRules(source, rel)])];
  if (/\bfetch\b/.test(code) && !FETCH_ALLOW.includes(rel)) v.push("fetch (any use)");
  for (const m of code.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) if (!/^["'][^"']*["']$/.test((m[1] ?? "").trim())) v.push("import() with a computed argument");
  for (const m of code.matchAll(/\brequire\s*\(\s*([^)]*)\)/g)) if (!/^["'][^"']*["']$/.test((m[1] ?? "").trim())) v.push("require() with a computed argument");
  for (const s of importSpecifiers(code)) if (BANNED_IMPORT.test(s)) v.push(`banned import ${s}`);
  if (/^\s*["']use server["']/m.test(code) || /["']use server["']/.test(code)) v.push("use server");
  if (/\b(unstable_cache|revalidateTag|revalidatePath|cacheTag)\b/.test(code)) v.push("Next cache API");
  // A cache key or storage key carrying the word group: a string literal argument of cache(...) / a key-ish call.
  for (const m of code.matchAll(/\b(?:cache|setItem|getItem|removeItem|cacheKey|key)\s*\(\s*(["'`][^"'`]*["'`])/g)) if (/group/i.test(m[1] ?? "")) v.push("a key containing group");
  if (/\bcache\s*\(\s*["'`]/.test(code)) v.push("string cache key");
  for (const call of consoleCalls(code)) {
    const args = call.replace(/^\s*[`"']\[group\]/, "`"); // the mandated `[group]` prefix is the only place the word may appear
    if (/group/i.test(args)) v.push("log line with the word group");
    if (/\.name\b|\bname\b|\bsetting\s*[.\[]|\.lanes\b|subject|sender|title|\.message\b/.test(args)) v.push("log line with a name, setting or text");
  }
  // A per-company loader may be imported (as a value) only by the files named in LOADER_ALLOW.
  const allowedLoaders = LOADER_ALLOW[rel] ?? [];
  if (!allowedLoaders.includes("*")) for (const n of importedValueNames(code)) if ((LOADER_NAMES as readonly string[]).includes(n) && !allowedLoaders.includes(n)) v.push(`imports the per-company loader ${n}`);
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
    // T-308 step 0: one bad sample per rule that had none, and the new rules.
    ["nextUrl", "lib/group-x.ts", "export const f = (r: any) => r.nextUrl.pathname;"],
    ["window.location", "lib/group-x.ts", "export const f = () => window.location.pathname;"],
    ["a bare location.pathname", "lib/group-x.ts", "export const f = () => location.pathname;"],
    ["document.location", "lib/group-x.ts", "export const f = () => document.location;"],
    ["formData", "lib/group-x.ts", "export const f = (r: any) => r.formData();"],
    ["FormData", "lib/group-x.ts", "export const f = (r: Request) => new FormData();"],
    ["sessionStorage", "lib/group-x.ts", 'export const f = () => sessionStorage.getItem("a");'],
    ["localStorage", "lib/group-x.ts", 'export const f = () => localStorage.getItem("a");'],
    ["useSearchParams", "lib/group-x.ts", 'import { useSearchParams } from "next/navigation";\nexport const f = () => useSearchParams();'],
    ["useSelectedLayoutSegment", "lib/group-x.ts", 'import { useSelectedLayoutSegments } from "next/navigation";\nexport const f = () => useSelectedLayoutSegments();'],
    ["a computed require()", "lib/group-x.ts", "export const f = (n: string) => require(n);"],
    ["unstable_cache", "lib/group-x.ts", 'import { unstable_cache } from "next/cache";\nexport const f = unstable_cache(async () => 1);'],
    ["revalidatePath", "lib/group-x.ts", 'import { revalidatePath } from "next/cache";\nexport const f = () => revalidatePath("/");'],
    ["revalidateTag", "lib/group-x.ts", 'import { revalidateTag } from "next/cache";\nexport const f = () => revalidateTag("t");'],
    ["cacheTag", "lib/group-x.ts", 'import { cacheTag } from "next/cache";\nexport const f = () => cacheTag("t");'],
    ['client["rpc"]', "lib/group-x.ts", 'export const f = (c: any) => c["rpc"]("x");'],
    ['client["schema"]', "lib/group-x.ts", 'export const f = (c: any) => c["schema"]("core");'],
    ["a log line containing group", "lib/group-x.ts", 'export const f = () => console.warn("[group] x", "group failed");'],
    ["a log line with a subject", "lib/group-x.ts", "export const f = (m: any) => console.warn(`[group] failed ${m.subject}`);"],
    ["a property taken without a call", "lib/group-x.ts", "export const f = (c: any) => c.from;"],
    ["a property taken with optional chaining", "lib/group-x.ts", 'export const f = (c: any) => c?.rpc("x");'],
    ["a property on a new line", "lib/group-x.ts", 'export const f = (c: any) => c\n  .schema("core");'],
    ["destructured from", "lib/group-x.ts", "export const f = (c: any) => { const { from } = c; return from; };"],
    ["destructured rpc with an alias", "lib/group-x.ts", "export const f = (c: any) => { const { rpc: r, other } = c; return r; };"],
    ["destructured schema from a call", "lib/group-x.ts", "export const f = (c: any) => { const { schema } = c.get(); return schema; };"],
    ["from.call", "lib/group-x.ts", "export const f = (from: any, c: any) => from.call(c, 't');"],
    ["rpc.apply", "lib/group-x.ts", "export const f = (rpc: any, c: any) => rpc.apply(c, []);"],
    ["schema.bind", "lib/group-x.ts", "export const f = (schema: any, c: any) => schema.bind(c);"],
    ["Reflect.get", "lib/group-x.ts", 'export const f = (c: object) => Reflect.get(c, "x");'],
    ["Reflect.apply", "lib/group-x.ts", "export const f = (fn: () => void) => Reflect.apply(fn, null, []);"],
    ['g["require" + "Lane"]', "lib/group-x.ts", 'export const f = (g: any) => g["require" + "Lane"]("AA");'],
    ["a template computed member", "lib/group-x.ts", "export const f = (g: any, k: string) => g[`require${k}`]('AA');"],
    ["a variable plus a string member", "lib/group-x.ts", 'export const f = (g: any, k: string) => g[k + "Lane"]("AA");'],
    ["fetch(", "lib/group-x.ts", 'export const f = () => fetch("/x");'],
    ["window.fetch", "lib/group-x.ts", 'export const f = () => window.fetch("/x");'],
    ['globalThis["fetch"]', "lib/group-x.ts", 'export const f = () => globalThis["fetch"]("/x");'],
    ["globalThis.fetch", "lib/group-x.ts", 'export const f = () => globalThis.fetch("/x");'],
    ["a fetch alias", "lib/group-x.ts", "export const f = fetch;"],
    ["getLaneJobClient", "lib/group-x.ts", "export const f = (g: any) => g.getLaneJobClient('AA');"],
    ["requireRole", "lib/group-x.ts", "export const f = (g: any) => g.requireRole('AA', ['owner']);"],
    ["importing a per-company loader outside the fan-out file", "components/group-x.tsx", 'import { briefingFor } from "@/lib/briefing";\nexport const X = () => briefingFor;'],
    ["importing waitingCount", "lib/group-merge.ts", 'import { waitingCount } from "./approvals";\nexport const f = waitingCount;'],
    // The stripper can be fooled; the textual rules also run on the raw source.
    ["a database call after a regex literal containing //", "lib/group-x.ts", 'const re = /a\\/\\//; const u = /https?:\\/\\//;\nexport const f = (c: any) => c.from("t"); // x'],
    ["a database call hidden behind JSX text with //", "components/group-x.tsx", 'export const X = (c: any) => <p>see http://x /* y</p>;\nexport const g = (c: any) => c.rpc("x");\n/* z */'],
    ["an opener after a regex literal containing /*", "lib/group-x.ts", 'const re = /a\\/*b/;\nexport const f = (g: any) => g.requireLane("AA");'],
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
    const ok = '// no direct call here, and the directive is not used\n/* nothing to see */\nimport { redirect } from "next/navigation";\nexport const f = () => { console.warn(`[group] section unavailable ${laneId}`, Array.from([1]), Buffer.from("a"), Uint8Array.from([1]), new Float32Array(2)); redirect("/"); };';
    expect(scanGroupSource("lib/group-ok.ts", ok)).toEqual([]);
    // Array.from / Buffer.from / typed-array .from are not database access.
    for (const e of ["Array.from(x)", "Buffer.from(x)", "Uint8Array.from(x)", "BigInt64Array.from(x)", "Array\n  .from(x)"]) expect(scanGroupSource("lib/group-ok.ts", `export const f = (x: any) => ${e};`), e).toEqual([]);
    // type-only and non-loader imports are fine; a literal-keyed array is not a computed member name.
    expect(scanGroupSource("components/group-ok.tsx", 'import type { BriefingView } from "@/lib/briefing";\nimport { x } from "./y";\nexport const f = (a: number[]) => [1, 2].map((n) => a[n + 1]);')).toEqual([]);
  });

  it("the resolver rule: an import that leads to a file starting with 'use server' is caught, comments before the directive do not hide it", () => {
    const files: Record<string, string> = {
      "lib/other-actions.ts": '"use server";\nexport async function a() {}',
      "lib/sneaky.ts": '// a note\n/* more */\n\n  \'use server\';\nexport async function b() {}',
      "lib/fine.ts": '// "use server" in a comment only\nexport const c = 1;',
      "app/group/local.ts": '"use server";\nexport const d = 1;',
      "components/dir/index.tsx": '"use server";\nexport const e = 1;',
    };
    const read = (p: string) => files[p] ?? null;
    const run = (rel: string, src: string) => importedServerActionFiles(rel, src, read);
    expect(run("app/group/page.tsx", 'import { a } from "@/lib/other-actions";')).toEqual(["lib/other-actions.ts"]);
    expect(run("app/group/page.tsx", 'import { b } from "../../lib/sneaky";')).toEqual(["lib/sneaky.ts"]);
    expect(run("app/group/page.tsx", 'import { d } from "./local";')).toEqual(["app/group/local.ts"]);
    expect(run("lib/group-x.ts", 'import { e } from "@/components/dir";')).toEqual(["components/dir/index.tsx"]);
    expect(run("lib/group-x.ts", 'export { a } from "./other-actions";\nconst m = await import("./other-actions");')).toEqual(["lib/other-actions.ts", "lib/other-actions.ts"]);
    expect(run("app/group/page.tsx", 'import { c } from "@/lib/fine";\nimport { x } from "react";\nimport { y } from "@nichols/ui";\nimport { z } from "@/lib/missing";')).toEqual([]);
    expect(resolveSpecifier("app/group/more/page.tsx", "../../../lib/x")).toBe("lib/x");
    expect(resolveSpecifier("lib/group-x.ts", "react")).toBeNull();
  });

  it("the allow-lists are pinned: request tokens and fetch are empty, the one company opener is the fan-out file", () => {
    expect(REQUEST_TOKEN_ALLOW).toEqual({});
    expect(FETCH_ALLOW).toEqual([]);
    expect(COMPANY_OPENER_ALLOW).toEqual(["lib/group-home.ts"]);
    expect(LOADER_ALLOW).toEqual({ "lib/group-home.ts": ["*"] });
    expect(SERVER_ACTION_IMPORT_ALLOW).toEqual({ "app/group/layout.tsx": ["app/sign-in/actions.ts"], "app/group/more/page.tsx": ["app/sign-in/actions.ts"] });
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
  it("only the fan-out file opens a company, and it has the fake-loader test (the allow-list is pinned)", () => {
    expect(COMPANY_OPENER_ALLOW).toEqual(["lib/group-home.ts"]);
    for (const rel of groupFiles) if (!COMPANY_OPENER_ALLOW.includes(rel)) expect(COMPANY_OPENERS.test(readFileSync(join(WEB, rel), "utf8")), rel).toBe(false);
    expect(existsSync(join(WEB, "lib/group-home.test.ts"))).toBe(true);
  });
  it("lib/group-home*.ts exists only together with its fake-loader test, which exercises perLane and the lane-code cases", () => {
    const homeFiles = rels("lib").filter((r) => /^lib\/group-home[^/]*\.ts$/.test(r) && !isTest(r));
    expect(homeFiles, "the fan-out file is part of this check").toContain("lib/group-home.ts");
    const proof = join(WEB, "lib/group-home.test.ts");
    expect(existsSync(proof), "lib/group-home.test.ts must exist whenever lib/group-home*.ts does").toBe(true);
    const text = readFileSync(proof, "utf8");
    for (const needle of ["perLane(", "toHaveBeenCalledTimes", "\"group\"", "undefined", "never a lane outside the members"]) expect(text, needle).toContain(needle);
  });
  it("every import of a group file that resolves to a file in this app is checked: none leads to a 'use server' file", () => {
    for (const rel of groupFiles) {
      const bad = importedServerActionFiles(rel, readFileSync(join(WEB, rel), "utf8"), (p) => {
        const f = join(WEB, p);
        return existsSync(f) && statSync(f).isFile() ? readFileSync(f, "utf8") : null;
      });
      expect(bad.filter((b) => !(SERVER_ACTION_IMPORT_ALLOW[rel] ?? []).includes(b)), rel).toEqual([]);
    }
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
