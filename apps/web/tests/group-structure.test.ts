// T-306 (spec 13.3, 13.4, 16 test 19), strengthened after review and again in T-308 (step 0 and the review of T-308 to T-310). The group view is a way of looking, never a permission, and
// it stores nothing. Every group file is PARSED with the TypeScript compiler API (so comments, strings, regex literals and JSX text are what the language says they are, and a comment may say
// anything) and checked:
//   * group files issue no query of their own: no property `rpc` / `from` / `schema` (read, call, destructured, bound, bracketed or reached through Reflect), no company client or role guard
//     (the opener allow-list is one file), no `fetch` or `globalThis`, no `@supabase/*` or other client entry point;
//   * nothing reads a lane code or a group from the URL, a form, a cookie, headers or storage (`params`, `searchParams`, `useParams`, `usePathname`, `next/headers`, `location`, ...), and a page
//     or layout under app/group takes nothing but `children`;
//   * IMPORTS are an allow-list per kind of file (`IMPORT_ALLOW`): a value import that is not named there fails (types are free); only `lib/group-home.ts` may import a per-company loader;
//   * the whole import GRAPH from every group file (non-group files included) reaches no "use server" file but the pinned sign-out action and none of the named write modules (reply drawer,
//     reply action, news refresh, briefing auto and actions, the Messages send box, any `-actions` file);
//   * no route handler and no server action under app/group; no dynamic import with a computed argument;
//   * no cache key, storage key or log field carrying the word group, and no log line carrying a name, a setting or mail text;
//   * every exported `read*` function of lib/group-home.ts has a "called once per member with exactly the members' lane ids" case in the fake-loader test.
// The scanner is itself tested against a list of bad samples below. The files scanned are found by walking apps/web/lib and apps/web/components recursively (files AND directories whose name
// starts with `group`) and everything under app/group.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { groupPagePaths } from "@nichols/ui";

const WEB = resolve(__dirname, "..");

// ---------------------------------------------------------------- allow-lists (named; pinned by a test below)

/** Files that may read one of the URL / request tokens (for example `searchParams`), by path relative to apps/web, with the tokens they may use. Empty: a later task adds a file here together with its reason. */
export const REQUEST_TOKEN_ALLOW: Readonly<Record<string, readonly string[]>> = {};
/**
 * Files that may open a company (`requireLane`, `requireRole`, `getLaneClient`, `getLaneJobClient`). Exactly one: the fan-out file, which has the fake-loader test (lib/group-home.test.ts) that
 * proves each loader is called once per member with exactly the members' lane ids (spec 13.3), never "group", an array or undefined. Adding a file here is a decision, not an edit.
 */
export const COMPANY_OPENER_ALLOW: readonly string[] = ["lib/group-home.ts"];
/** Group files that may use fetch(). Empty: a group page reads stored data only and calls no URL. */
export const FETCH_ALLOW: readonly string[] = [];
/** Files that start with "use server" and may be reached from a group file: the sign-out action every company layout also passes to the shell (signing out writes nothing outside the session). */
export const SERVER_ACTION_REACH_ALLOW: readonly string[] = ["app/sign-in/actions.ts"];
/** Modules no group file may reach through any chain of imports: anything that writes (reply, news refresh, briefing runs, Messages send) or is a server action. Matched on the file's base name. */
export const WRITE_MODULE_DENY = /(?:^|\/)(?:reply-drawer|reply-action|reply-client|reply|news-refresh|news-run|briefing-auto|briefing-actions|news-actions|messages-send|teams-send[\w-]*|[\w-]+-actions)\.(?:ts|tsx|js|mjs)$/;

type Allow = Readonly<Record<string, readonly string[] | "*">>;
/** Free for every group file: React, links and the shared UI package. */
const COMMON: Allow = { react: "*", "next/link": "*", "@nichols/ui": "*" };
/**
 * VALUE imports a group file may make, per kind of file, by package name or by path (relative to apps/web, no extension) with the names allowed (`"*"` = any). Imports of other GROUP files, and
 * type-only imports, are free. A new import needs a visible edit here. Only the fan-out kind may import a per-company loader.
 */
export const IMPORT_ALLOW: Readonly<Record<"fanout" | "merge" | "sections" | "access" | "component" | "page", Allow>> = {
  fanout: {
    "@nichols/core/auth": ["AuthError"],
    "lib/approvals-count": ["waitingCount"],
    "lib/briefing": ["briefingFor", "latestBriefing", "withSummaryApplied"],
    "lib/first-name": ["firstNameFor"],
    "lib/guards": ["guards"],
    "lib/home-finance": ["hasFinanceView", "homeFinanceFor"],
    "lib/home-tz": ["HOME_TZ"],
    "lib/lane-modules": ["laneGate"],
  },
  merge: { "@nichols/briefing/domain": ["attentionBand", "sameInvitation"] },
  sections: {},
  access: {
    react: ["cache"],
    "next/navigation": ["redirect"],
    "next/server": ["connection"],
    "@nichols/core/auth": ["AuthError"],
    "@nichols/core/env/server": ["getGroupViewSetting"],
    "lib/guards": ["guards"],
  },
  component: {
    ...COMMON,
    "@nichols/briefing/domain": ["aheadSummaryText", "formatDayIn", "staleDataLine"],
    "lib/home-tz": ["HOME_TZ"],
    "lib/fresh-window": ["freshWindowText"],
    "lib/home-finance": ["financeCards"],
    "components/attention-rows": ["AttentionRow", "LookAheadRow", "TodayEventRow"],
    "components/home-ai-briefing": ["AiBriefing", "notesByMessage"],
  },
  page: {
    ...COMMON,
    "next/navigation": ["notFound"],
    "lib/brand": ["BRAND"],
    "lib/format-date": ["eyebrowDate"],
    "lib/home-tz": ["HOME_TZ"],
    "components/page-skeleton": ["CardSkeleton", "PageSkeleton"],
    "components/home-auto-refresh": ["HomeAutoRefresh"],
    "components/shell": ["Shell"],
    "components/shell-fallback": ["ShellFallback"],
    "components/sign-out-form": ["SignOutForm"],
    "components/theme-toggle": ["ThemeToggle"],
    "app/sign-in/actions": ["signOut"],
  },
};

export type GroupKind = keyof typeof IMPORT_ALLOW;
/** The kind of a group file, from its path (relative to apps/web). */
export function kindOf(rel: string): GroupKind {
  if (rel === "lib/group-home.ts") return "fanout";
  if (rel === "lib/group-merge.ts") return "merge";
  if (rel === "lib/group-sections.ts") return "sections";
  if (rel.startsWith("lib/")) return "access";
  if (rel.startsWith("components/")) return "component";
  return "page";
}
/** A path (relative to apps/web, any extension or none) that is itself a group file: imports of those are free. */
const isGroupLocal = (p: string) => /^(?:lib|components)\/(?:[^/]+\/)*group[^/]*(?:\/|$)/.test(p) || p.startsWith("app/group/");

// ---------------------------------------------------------------- the scanner

const sourceFile = (rel: string, text: string) => ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(rel) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
function walkNodes(node: ts.Node, fn: (n: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (c) => walkNodes(c, fn));
}

const REQUEST_IDENTIFIERS = ["useParams", "usePathname", "useSearchParams", "useSelectedLayoutSegment", "useSelectedLayoutSegments", "nextUrl", "localStorage", "sessionStorage", "searchParams", "params"] as const;
const DB_NAMES = new Set(["rpc", "from", "schema"]);
const COMPANY_OPENER_NAMES = new Set(["requireLane", "requireRole", "getLaneClient", "getLaneJobClient"]);
const NOT_DB_OWNER = /^(?:Array|Buffer|ArrayBuffer|[A-Za-z0-9]*Array)$/;
const BANNED_IMPORT = /^(?:next\/headers|@nichols\/core\/(?:lane-router|db|inngest|secrets|audit)(?:\/.*)?|@supabase\/.*|.*-actions(?:\.[a-z]+)?|.*briefing-auto(?:\.[a-z]+)?|@nichols\/ai(?:\/.*)?|@nichols\/connectors(?:\/.*)?|@anthropic-ai\/.*|openai(?:\/.*)?)$/i;

const strLike = (n: ts.Node | undefined): string | null => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
const isConcat = (n: ts.Node): boolean => ts.isTemplateExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && (strLike(n.left) !== null || strLike(n.right) !== null || ts.isTemplateExpression(n.left) || ts.isTemplateExpression(n.right) || isConcat(n.left) || isConcat(n.right)));

/** A literal import specifier with whether the import is type-only and the value names it brings (default = "default", namespace = "*"). */
type ImportInfo = { spec: string; typeOnly: boolean; names: string[] };
/** Every import, re-export, dynamic import and require in a parsed file. A computed dynamic import or require is reported separately. */
export function importsOf(sf: ts.SourceFile): { imports: ImportInfo[]; computed: string[] } {
  const imports: ImportInfo[] = [];
  const computed: string[] = [];
  walkNodes(sf, (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const names: string[] = [];
      if (c?.name) names.push("default");
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.push("*");
        else for (const e of c.namedBindings.elements) if (!e.isTypeOnly) names.push((e.propertyName ?? e.name).text);
      }
      imports.push({ spec: n.moduleSpecifier.text, typeOnly: c?.isTypeOnly === true || (c?.namedBindings !== undefined && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly) && !c.name), names });
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const names = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text) : ["*"];
      imports.push({ spec: n.moduleSpecifier.text, typeOnly: n.isTypeOnly, names });
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const lit = strLike(n.arguments[0]);
      if (lit === null) computed.push(n.expression.kind === ts.SyntaxKind.ImportKeyword ? "import() with a computed argument" : "require() with a computed argument");
      else imports.push({ spec: lit, typeOnly: false, names: ["*"] });
    }
  });
  return { imports, computed };
}

/** Specifiers of every import / export-from / dynamic import / require with a literal argument. */
export function importSpecifiers(code: string, rel = "x.ts"): string[] {
  return importsOf(sourceFile(rel, code)).imports.map((i) => i.spec);
}

/** Whether a file's directive prologue holds "use server" (comments and blank lines before it do not hide it). */
export function startsWithUseServer(text: string): boolean {
  const sf = sourceFile("x.ts", text);
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) {
      if (st.expression.text === "use server") return true;
      continue;
    }
    break;
  }
  return false;
}

const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx"];
/** Path (relative to apps/web, no extension handling) of a relative or `@/` import, or null for a package import. */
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

/** The existing file a local specifier leads to, with its text, using `read` (path relative to apps/web → text or null). */
function resolveFile(rel: string, spec: string, read: (path: string) => string | null): { path: string; text: string } | null {
  const base = resolveSpecifier(rel, spec);
  if (base === null) return null;
  for (const suffix of RESOLVE_SUFFIXES) {
    const text = read(base + suffix);
    if (text !== null) return { path: base + suffix, text };
  }
  return null;
}

/** Parsed value imports per file path (module level, so every group file's walk shares them). */
const PARSED = new Map<string, { text: string; imports: ImportInfo[]; useServer: boolean }>();

/**
 * Everything a group file reaches through value imports, through ANY number of levels (non-group files included), that must not be reachable: a "use server" file other than the pinned
 * sign-out action, or a module on the write deny-list. Returns `"{via chain}"` strings. `read` returns a file's text by path relative to apps/web, or null when there is none.
 */
export function reachableForbidden(start: string, source: string, read: (path: string) => string | null): string[] {
  const out: string[] = [];
  const factsOf = (path: string, text: string) => {
    // The graphs of the group files overlap almost completely; parse each file once (keyed by path, valid only for the same text).
    const hit = PARSED.get(path);
    if (hit && hit.text === text) return hit;
    const imports = importsOf(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)).imports;
    const facts = { text, imports, useServer: startsWithUseServer(text) };
    PARSED.set(path, facts);
    return facts;
  };
  const seen = new Set<string>([start]);
  const queue: { path: string; text: string; chain: string[] }[] = [{ path: start, text: source, chain: [start] }];
  while (queue.length > 0) {
    const cur = queue.shift() as { path: string; text: string; chain: string[] };
    for (const imp of factsOf(cur.path, cur.text).imports) {
      if (imp.typeOnly) continue;
      const f = resolveFile(cur.path, imp.spec, read);
      if (!f || seen.has(f.path)) continue;
      seen.add(f.path);
      const chain = [...cur.chain, f.path];
      if (WRITE_MODULE_DENY.test(f.path)) out.push(chain.join(" > "));
      else if (factsOf(f.path, f.text).useServer && !SERVER_ACTION_REACH_ALLOW.includes(f.path)) out.push(chain.join(" > "));
      else queue.push({ path: f.path, text: f.text, chain });
    }
  }
  return out;
}

/** Value imports of a group file that are not on its kind's allow-list (empty = fine). Other group files and type-only imports are free. */
export function importViolations(rel: string, source: string, kindOverride?: GroupKind): string[] {
  const allow = IMPORT_ALLOW[kindOverride ?? kindOf(rel)];
  const out: string[] = [];
  for (const imp of importsOf(sourceFile(rel, source)).imports) {
    if (imp.typeOnly) continue;
    const local = resolveSpecifier(rel, imp.spec);
    if (local !== null && isGroupLocal(local)) continue;
    const key = local ?? imp.spec;
    const allowed = allow[key];
    if (allowed === undefined) out.push(`import not on the allow-list: ${imp.spec}`);
    else if (allowed !== "*") for (const n of imp.names) if (!allowed.includes(n)) out.push(`import not on the allow-list: ${n} from ${imp.spec}`);
  }
  return out;
}

/** Every rule that a group file's source breaks (empty = clean). `rel` is the path relative to apps/web. */
export function scanGroupSource(rel: string, source: string): string[] {
  const sf = sourceFile(rel, source);
  const v = new Set<string>();
  const allowedTokens = REQUEST_TOKEN_ALLOW[rel] ?? [];
  const token = (name: string) => {
    if (!allowedTokens.includes(name)) v.add(`request or storage token ${name}`);
  };
  const inAppGroup = rel.startsWith("app/group/");
  walkNodes(sf, (n) => {
    if (ts.isIdentifier(n)) {
      const t = n.text;
      if ((REQUEST_IDENTIFIERS as readonly string[]).includes(t)) token(t);
      if (/^formdata$/i.test(t)) token("formData");
      if (inAppGroup && t === "props") v.add("a page or layout under app/group touches props");
      if (t === "Reflect") v.add("Reflect");
      if (t === "globalThis" || t === "fetch") {
        if (!FETCH_ALLOW.includes(rel)) v.add("fetch / globalThis");
      }
      if (COMPANY_OPENER_NAMES.has(t) && !COMPANY_OPENER_ALLOW.includes(rel)) v.add("opens a company (requireLane/requireRole/getLaneClient)");
      if (t === "unstable_cache" || t === "revalidateTag" || t === "revalidatePath" || t === "cacheTag") v.add("Next cache API");
      if (t === "location" && n.parent && ((ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n) || (ts.isElementAccessExpression(n.parent) && n.parent.expression === n))) token("location");
    }
    if (ts.isStringLiteralLike(n) && COMPANY_OPENER_NAMES.has(n.text) && !COMPANY_OPENER_ALLOW.includes(rel) && !ts.isImportDeclaration(n.parent)) v.add("opens a company (requireLane/requireRole/getLaneClient)");
    if (ts.isPropertyAccessExpression(n)) {
      const name = n.name.text;
      const owner = ts.isIdentifier(n.expression) ? n.expression.text : null;
      if (DB_NAMES.has(name) && !(owner !== null && NOT_DB_OWNER.test(owner))) v.add("direct database access (.rpc/.from/.schema)");
      if (owner !== null && DB_NAMES.has(owner) && (name === "call" || name === "apply" || name === "bind")) v.add("call/apply/bind on rpc/from/schema");
      if (owner !== null && /^(?:window|document|globalThis|self)$/.test(owner) && name === "location") token("window.location");
      if (owner === "document" && name === "cookie") token("document.cookie");
    }
    if (ts.isElementAccessExpression(n)) {
      const lit = strLike(n.argumentExpression);
      if (lit !== null && (DB_NAMES.has(lit) || lit === "fetch")) v.add(lit === "fetch" ? "fetch / globalThis" : "bracket access to from/rpc/schema");
      else if (isConcat(n.argumentExpression)) v.add("computed member name built by concatenation");
      if (ts.isIdentifier(n.expression) && n.expression.text === "document" && lit === "cookie") token("document.cookie");
    }
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      const name = n.propertyName && ts.isIdentifier(n.propertyName) ? n.propertyName.text : ts.isIdentifier(n.name) ? n.name.text : "";
      if (DB_NAMES.has(name)) v.add("destructuring of rpc/from/schema");
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isObjectLiteralExpression(n.left)) {
      for (const p of n.left.properties) if (p.name && ts.isIdentifier(p.name) && DB_NAMES.has(p.name.text)) v.add("destructuring of rpc/from/schema");
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isIdentifier(callee) && callee.text === "cookies") token("cookies(");
      if (ts.isIdentifier(callee) && callee.text === "headers") token("headers(");
      const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const first = strLike(n.arguments[0]) ?? (n.arguments[0] && ts.isTemplateExpression(n.arguments[0]) ? n.arguments[0].getText(sf) : null);
      if (["cache", "setItem", "getItem", "removeItem", "cacheKey", "key"].includes(calleeName) && first !== null && /group/i.test(first)) v.add("a key containing group");
      if (calleeName === "cache" && strLike(n.arguments[0]) !== null) v.add("string cache key");
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "console") {
        const args = [...n.arguments];
        // The mandated `[group]` prefix is the only place the word may appear.
        const text = args.map((a) => a.getText(sf)).join(", ").replace(/^\s*[`"']\[group\]/, "`");
        if (/group/i.test(text)) v.add("log line with the word group");
        if (/\.name\b|\bname\b|\bsetting\s*[.[]|\.lanes\b|subject|sender|title|\.message\b/.test(text)) v.add("log line with a name, setting or text");
      }
    }
    // A page or layout (default export) under app/group takes nothing but `children`.
    if (inAppGroup && ts.isFunctionDeclaration(n) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      const ok = n.parameters.length === 0 || (n.parameters.length === 1 && ts.isObjectBindingPattern(n.parameters[0]?.name as ts.BindingName) && (n.parameters[0]?.name as ts.ObjectBindingPattern).elements.every((e) => !e.dotDotDotToken && ts.isIdentifier(e.name) && e.name.text === "children" && !e.propertyName));
      if (!ok) v.add("a page or layout under app/group takes more than children");
    }
    if (inAppGroup && ts.isExportAssignment(n) && !n.isExportEquals) {
      const e = n.expression;
      if ((ts.isArrowFunction(e) || ts.isFunctionExpression(e)) && e.parameters.length > 0) v.add("a page or layout under app/group takes more than children");
    }
    if (ts.isExpressionStatement(n) && ts.isStringLiteral(n.expression) && n.expression.text === "use server") v.add("use server");
  });
  const { imports, computed } = importsOf(sf);
  for (const c of computed) v.add(c);
  for (const i of imports) if (BANNED_IMPORT.test(i.spec) || (i.typeOnly === false && /^@supabase\//.test(i.spec))) v.add(`banned import ${i.spec}`);
  for (const m of importViolations(rel, source)) v.add(m);
  return [...v];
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
    // Review of T-308 to T-310: what the text scanner passed.
    ["a supabase client import", "lib/group-x.ts", 'import { createClient } from "@supabase/supabase-js";\nexport const c = createClient;'],
    ["a supabase ssr import", "lib/group-x.ts", 'import { createServerClient } from "@supabase/ssr";\nexport const c = createServerClient;'],
    ["Object.values(props) in a page", "app/group/page.tsx", "export default async function P(props: any) { return Object.values(props); }"],
    ["props.params in a page", "app/group/page.tsx", "export default async function P(props: { params: Promise<unknown> }) { return props.params; }"],
    ["props spread into another component", "app/group/layout.tsx", "export default function L(props: any) { return <Inner {...props} />; }"],
    ["a page that takes more than children", "app/group/layout.tsx", "export default function L({ children, other }: { children: unknown; other: unknown }) { return other; }"],
    ["a default arrow page taking an argument", "app/group/x/page.tsx", "export default async (a: unknown) => a;"],
    ["a helper import that queries without a lane filter", "components/group-x.tsx", 'import { allMessages } from "@/lib/inbox-all";\nexport const X = allMessages;'],
    ["an import of a non-allowed name from a neighbour", "components/group-x.tsx", 'import { ReplyAction } from "@/components/attention-rows";\nexport const X = ReplyAction;'],
    ["a default import from a non-listed module", "components/group-x.tsx", 'import Thing from "@/components/thing";\nexport const X = Thing;'],
    ["a hard-coded lane on a company opener outside the fan-out file", "lib/group-page.ts", 'export const f = async (g: any) => g.requireLane("PKG");'],
    ["the opener name as a string key", "lib/group-x.ts", 'export const f = (g: any) => g["requireLane"]("AA");'],
    ["a loader imported by a component", "components/group-x.tsx", 'import { waitingCount } from "@/lib/approvals";\nexport const X = waitingCount;'],
    ["a dynamic import of a write module", "lib/group-x.ts", 'export const f = () => import("@/components/reply-drawer");'],
    // The old text scanner could be fooled; the parser cannot.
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
    expect(scanGroupSource("components/group-ok.tsx", 'import type { BriefingView } from "@/lib/briefing";\nimport { x } from "./group-y";\nexport const f = (a: number[]) => [1, 2].map((n) => a[n + 1]);')).toEqual([]);
  });

  it("the reach rule follows imports through ANY number of levels, non-group files included, and reports the chain", () => {
    const files: Record<string, string> = {
      "lib/other-actions.ts": '"use server";\nexport async function a() {}',
      "lib/sneaky.ts": "// a note\n/* more */\n\n  'use server';\nexport async function b() {}",
      "lib/fine.ts": '// "use server" in a comment only\nexport const c = 1;',
      "app/group/local.ts": '"use server";\nexport const d = 1;',
      "components/dir/index.tsx": '"use server";\nexport const e = 1;',
      // a three-level chain: group page > components/card > components/inner > components/reply-drawer (a write module)
      "components/card.tsx": 'import { Inner } from "./inner";\nexport const Card = Inner;',
      "components/inner.tsx": 'import { Drawer } from "@/components/reply-drawer";\nexport const Inner = Drawer;',
      "components/reply-drawer.tsx": '"use client";\nexport const Drawer = 1;',
      // the same chain through a use-server file at the bottom
      "lib/l1.ts": 'export { x } from "./l2";',
      "lib/l2.ts": 'const m = await import("./l3");\nexport const x = m;',
      "lib/l3.ts": '"use server";\nexport const y = 1;',
      // a cycle and a type-only edge do not hang or count
      "lib/c1.ts": 'import { c2 } from "./c2";\nexport const c1 = c2;',
      "lib/c2.ts": 'import { c1 } from "./c1";\nimport type { T } from "./other-actions";\nexport const c2 = c1;',
      "app/sign-in/actions.ts": '"use server";\nexport async function signOut() {}',
    };
    const read = (p: string) => files[p] ?? null;
    const run = (rel: string, src: string) => reachableForbidden(rel, src, read);
    expect(run("app/group/page.tsx", 'import { a } from "@/lib/other-actions";')).toEqual(["app/group/page.tsx > lib/other-actions.ts"]);
    expect(run("app/group/page.tsx", 'import { b } from "../../lib/sneaky";')).toEqual(["app/group/page.tsx > lib/sneaky.ts"]);
    expect(run("app/group/page.tsx", 'import { d } from "./local";')).toEqual(["app/group/page.tsx > app/group/local.ts"]);
    expect(run("lib/group-x.ts", 'import { e } from "@/components/dir";')).toEqual(["lib/group-x.ts > components/dir/index.tsx"]);
    expect(run("app/group/page.tsx", 'import { Card } from "@/components/card";')).toEqual(["app/group/page.tsx > components/card.tsx > components/inner.tsx > components/reply-drawer.tsx"]);
    expect(run("components/group-x.tsx", 'import { x } from "@/lib/l1";')).toEqual(["components/group-x.tsx > lib/l1.ts > lib/l2.ts > lib/l3.ts"]);
    expect(run("components/group-x.tsx", 'import { c1 } from "@/lib/c1";')).toEqual([]); // cycle, and a type-only edge to a server action
    expect(run("app/group/page.tsx", 'import { c } from "@/lib/fine";\nimport { x } from "react";\nimport { y } from "@nichols/ui";\nimport { z } from "@/lib/missing";')).toEqual([]);
    expect(run("app/group/layout.tsx", 'import { signOut } from "../sign-in/actions";')).toEqual([]); // the one pinned server action
    expect(resolveSpecifier("app/group/more/page.tsx", "../../../lib/x")).toBe("lib/x");
    expect(resolveSpecifier("lib/group-x.ts", "react")).toBeNull();
    for (const bad of ["components/reply-action.tsx", "components/news-refresh.tsx", "components/briefing-auto.tsx", "app/[laneId]/briefing-actions.ts", "app/[laneId]/news-actions.ts", "components/messages-send.tsx", "lib/reply.ts", "lib/x-actions.ts"]) expect(WRITE_MODULE_DENY.test(bad), bad).toBe(true);
    for (const fine of ["components/attention-rows.tsx", "components/home-ai-briefing.tsx", "lib/reply-text.ts", "lib/news-time.ts"]) expect(WRITE_MODULE_DENY.test(fine), fine).toBe(false);
  });

  it("the allow-list of imports: a new value import in each kind of file fails until it is added to IMPORT_ALLOW; types are free; other group files are free", () => {
    const bad = (rel: string, src: string) => importViolations(rel, src);
    expect(bad("components/group-x.tsx", 'import { inboxFor } from "@/lib/inbox";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import { anything } from "@/lib/lane-reads";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import { AttentionSection } from "@/components/home-briefing";')).toHaveLength(1); // not an allowed name from an allowed-looking neighbour
    expect(bad("components/group-x.tsx", 'import { AttentionRow, ReplyAction } from "@/components/attention-rows";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import Home from "@/components/home-page";')).toHaveLength(1);
    expect(bad("lib/group-merge.ts", 'import { rankAttention } from "@nichols/briefing/domain";')).toHaveLength(1);
    expect(bad("lib/group-merge.ts", 'import { guards } from "./guards";')).toHaveLength(1);
    expect(bad("lib/group-sections.ts", 'import { guards } from "./guards";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { inboxFor } from "./inbox";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { briefingFor, loadBriefing } from "./briefing";')).toHaveLength(1);
    expect(bad("app/group/page.tsx", 'import { GroupAttention } from "@/components/group-home-attention";\nimport { x } from "@/components/home-page";')).toHaveLength(1);
    // free: types, other group files, the named neighbours
    expect(bad("components/group-x.tsx", 'import type { BriefingView } from "@/lib/briefing";\nimport { type MailSection } from "@/lib/briefing";\nimport { settled } from "@/lib/group-home";\nimport { Y } from "./group-y";')).toEqual([]);
    expect(bad("components/group-x.tsx", 'import Link from "next/link";\nimport { useRef } from "react";\nimport { Badge } from "@nichols/ui";\nimport { AttentionRow } from "./attention-rows";')).toEqual([]);
    expect(bad("lib/group-home.ts", 'import { briefingFor, latestBriefing, withSummaryApplied } from "./briefing";\nimport { waitingCount } from "./approvals-count";')).toEqual([]);
  });

  it("the import allow-lists as they stand are pinned (a new import is a visible edit here)", () => {
    expect(IMPORT_ALLOW.fanout).toEqual({
      "@nichols/core/auth": ["AuthError"],
      "lib/approvals-count": ["waitingCount"],
      "lib/briefing": ["briefingFor", "latestBriefing", "withSummaryApplied"],
      "lib/first-name": ["firstNameFor"],
      "lib/guards": ["guards"],
      "lib/home-finance": ["hasFinanceView", "homeFinanceFor"],
      "lib/home-tz": ["HOME_TZ"],
      "lib/lane-modules": ["laneGate"],
    });
    expect(IMPORT_ALLOW.merge).toEqual({ "@nichols/briefing/domain": ["attentionBand", "sameInvitation"] });
    expect(IMPORT_ALLOW.sections).toEqual({});
    expect(Object.keys(IMPORT_ALLOW.component).sort()).toEqual(["@nichols/briefing/domain", "@nichols/ui", "components/attention-rows", "components/home-ai-briefing", "lib/fresh-window", "lib/home-finance", "lib/home-tz", "next/link", "react"]);
    expect(IMPORT_ALLOW.component["@nichols/briefing/domain"]).toEqual(["aheadSummaryText", "formatDayIn", "staleDataLine"]);
    expect(IMPORT_ALLOW.component["components/attention-rows"]).toEqual(["AttentionRow", "LookAheadRow", "TodayEventRow"]);
    expect(IMPORT_ALLOW.component["components/home-ai-briefing"]).toEqual(["AiBriefing", "notesByMessage"]);
    expect(Object.keys(IMPORT_ALLOW.access).sort()).toEqual(["@nichols/core/auth", "@nichols/core/env/server", "lib/guards", "next/navigation", "next/server", "react"]);
    expect(Object.keys(IMPORT_ALLOW.page).sort()).toEqual(["@nichols/ui", "app/sign-in/actions", "components/home-auto-refresh", "components/page-skeleton", "components/shell", "components/shell-fallback", "components/sign-out-form", "components/theme-toggle", "lib/brand", "lib/format-date", "lib/home-tz", "next/link", "next/navigation", "react"]);
    // only the fan-out kind imports a loader; no other kind lists one
    const LOADERS = ["briefingFor", "latestBriefing", "loadBriefing", "waitingCount", "homeFinanceFor", "homeFinanceDetailFor", "hasFinanceView", "laneGate", "firstNameFor", "homeFor", "inboxFor", "calendarFor", "guards"];
    for (const kind of ["merge", "sections", "component", "page"] as const) for (const names of Object.values(IMPORT_ALLOW[kind])) if (names !== "*") for (const n of names) expect(LOADERS, `${kind}: ${n}`).not.toContain(n);
    expect(SERVER_ACTION_REACH_ALLOW).toEqual(["app/sign-in/actions.ts"]);
  });

  it("the allow-lists are pinned: request tokens and fetch are empty, the one company opener is the fan-out file", () => {
    expect(REQUEST_TOKEN_ALLOW).toEqual({});
    expect(FETCH_ALLOW).toEqual([]);
    expect(COMPANY_OPENER_ALLOW).toEqual(["lib/group-home.ts"]);
  });

  it("comments are ignored exactly: a comment may name any banned word; a string, regex literal or JSX text holding comment markers hides nothing", () => {
    const words = '// params, requireLane, .from( and fetch( are only words here\n/* client.rpc("x"); "use server" */\nexport const f = 1;';
    expect(scanGroupSource("lib/group-ok.ts", words)).toEqual([]);
    expect(scanGroupSource("lib/group-x.ts", 'const a = "/*"; export const f = (x: any) => x.from("t"); // gone\n/* gone */').length).toBeGreaterThan(0);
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
    for (const rel of groupFiles) if (!COMPANY_OPENER_ALLOW.includes(rel)) expect(scanGroupSource(rel, readFileSync(join(WEB, rel), "utf8")), rel).not.toContain("opens a company (requireLane/requireRole/getLaneClient)");
    expect(existsSync(join(WEB, "lib/group-home.test.ts"))).toBe(true);
  }, 30_000);
  it("lib/group-home*.ts exists only together with its fake-loader test, which exercises perLane and the lane-code cases", () => {
    const homeFiles = rels("lib").filter((r) => /^lib\/group-home[^/]*\.ts$/.test(r) && !isTest(r));
    expect(homeFiles, "the fan-out file is part of this check").toContain("lib/group-home.ts");
    const proof = join(WEB, "lib/group-home.test.ts");
    expect(existsSync(proof), "lib/group-home.test.ts must exist whenever lib/group-home*.ts does").toBe(true);
    const text = readFileSync(proof, "utf8");
    for (const needle of ["perLane(", "toHaveBeenCalledTimes", "\"group\"", "undefined", "never a lane outside the members"]) expect(text, needle).toContain(needle);
  });
  const readApp = (p: string) => {
    const f = join(WEB, p);
    return existsSync(f) && statSync(f).isFile() ? readFileSync(f, "utf8") : null;
  };
  it("the whole import graph of every group file (non-group files included) reaches no server action but the pinned sign-out, and none of the write modules", () => {
    for (const rel of groupFiles) expect(reachableForbidden(rel, readFileSync(join(WEB, rel), "utf8"), readApp), rel).toEqual([]);
  }, 30_000);
  it("every exported read* function of lib/group-home.ts has a 'called once per member' case in the fake-loader test", () => {
    const exported = [...readFileSync(join(WEB, "lib/group-home.ts"), "utf8").matchAll(/export (?:async )?function (read\w+)/g)].map((m) => m[1] as string);
    expect(exported.length).toBeGreaterThanOrEqual(3);
    const proof = readFileSync(join(WEB, "lib/group-home.test.ts"), "utf8");
    for (const name of exported) expect(proof, `${name} needs a describe('${name}: ... once per member ...') in lib/group-home.test.ts`).toMatch(new RegExp(`describe\\("${name}\\b[^"]*once per member`));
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
    const calls: string[] = [];
    walkNodes(sourceFile("page.tsx", readFileSync(join(WEB, "app/group/[...rest]/page.tsx"), "utf8")), (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) calls.push(n.expression.text);
    });
    expect(calls.indexOf("loadGroup")).toBeGreaterThan(-1);
    expect(calls.indexOf("notFound")).toBeGreaterThan(calls.indexOf("loadGroup"));
  });
  it("every group page (except the catch-all) has a sibling loading.tsx", () => {
    for (const r of real) expect(existsSync(join(WEB, r.replace(/page\.tsx$/, "loading.tsx"))), r).toBe(true);
  });
});
