// T-322 (docs/specs/group-summary.md 6.7 item 4): the combined summary run (lib/combined-summary-run.ts) puts two companies' text into one model call and stores the result. It must never be able to
// REACH anything that sends, writes outside its own table, or reads a message body: this test walks its import graph (through every local file it reaches, any depth) and fails on a connector, a
// body reader, the approvals module, the briefing's reply proposals, any reply module, any `*-actions` ("use server") file, or a finance write. Each rule has a bad sample that must fail.
// Why a small walker here and not the one in group-structure.test.ts: that file is a test file (importing it would register its whole suite a second time), and its walker answers a different
// question (it FORBIDS the AI module for group files; this run uses it on purpose). The two share the same parser (typescript) and the same import-resolution idea (`@/` and relative paths).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const WEB = resolve(__dirname, "..");
const RUN = "lib/combined-summary-run.ts";
const READER = "lib/combined-summary.ts";
/** The Google connector subpath, built from two parts so it never appears as one string outside packages/connectors. */
const GOOGLE_ENTRY = ["@nichols/connectors", "google"].join("/");

type Imp = { spec: string; typeOnly: boolean; names: string[] };
function importsIn(path: string, text: string): Imp[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Imp[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const names: string[] = [];
      if (c?.name) names.push("default");
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.push("*");
        else for (const e of c.namedBindings.elements) names.push((e.propertyName ?? e.name).text);
      }
      out.push({ spec: n.moduleSpecifier.text, typeOnly: c?.isTypeOnly === true, names });
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const names = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements.map((e) => (e.propertyName ?? e.name).text) : ["*"];
      out.push({ spec: n.moduleSpecifier.text, typeOnly: n.isTypeOnly, names });
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const a = n.arguments[0];
      // A computed argument cannot be resolved: reported as a specifier no rule allows.
      out.push({ spec: a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) ? a.text : "<computed>", typeOnly: false, names: ["*"] });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx"];
function localPath(from: string, spec: string): string | null {
  let base: string[];
  if (spec.startsWith("@/")) base = [];
  else if (spec.startsWith("./") || spec.startsWith("../")) base = from.split("/").slice(0, -1);
  else return null;
  const parts: string[] = [];
  for (const seg of [...base, ...spec.replace(/^@\//, "").split("/")]) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

const FORBIDDEN_SPEC: [RegExp, string][] = [
  [/^@nichols\/connectors(?:\/|$)/, "a connector"],
  [/^@nichols\/approvals(?:\/|$)/, "the approvals module"],
  [/^@nichols\/finance(?:\/|$)/, "the finance module"],
  [/briefing-proposals/, "briefing-proposals"],
  [/(?:^|\/)(?:[\w-]*-)?reply(?:-[\w-]*)?(?:\.[a-z]+)?$/, "a reply module"],
  [/-actions(?:\.[a-z]+)?$/, "a server-action file"],
  [/briefing-auto(?:\.[a-z]+)?$/, "briefing-auto"],
  [/<computed>/, "a computed import"],
];
const FORBIDDEN_NAMES = ["readBody", "readMailBody"];
/** A write verb on the `fin` schema, anywhere in a reached file. */
const FIN_WRITE = /schema\(\s*["'`]fin["'`]\s*\)[\s\S]{0,300}?\.(?:insert|update|upsert|delete)\(|\.rpc\(\s*["'`]fin_[a-z_]*(?:post|write|insert|update|delete|sync)/i;
const hasUseServer = (text: string): boolean => {
  const sf = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest, true);
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) {
      if (st.expression.text === "use server") return true;
      continue;
    }
    break;
  }
  return false;
};

/** Every violation reachable from `start`, as "chain > reason". `read` answers a path (relative to apps/web) with its text or null. Type-only imports are free (they are erased). */
export function reachViolations(start: string, read: (path: string) => string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>([start]);
  const queue: { path: string; chain: string[] }[] = [{ path: start, chain: [start] }];
  while (queue.length > 0) {
    const { path, chain } = queue.shift() as { path: string; chain: string[] };
    const text = read(path);
    if (text === null) continue;
    if (FIN_WRITE.test(text)) out.push(`${chain.join(" > ")} > a finance write`);
    if (path !== start && hasUseServer(text)) out.push(`${chain.join(" > ")} > "use server"`);
    for (const imp of importsIn(path, text)) {
      if (imp.typeOnly) continue;
      for (const [re, why] of FORBIDDEN_SPEC) if (re.test(imp.spec)) out.push(`${chain.join(" > ")} > ${imp.spec} (${why})`);
      for (const n of imp.names) if (FORBIDDEN_NAMES.includes(n)) out.push(`${chain.join(" > ")} > ${n} from ${imp.spec}`);
      const base = localPath(path, imp.spec);
      if (base === null) continue;
      const hit = SUFFIXES.map((s) => base + s).find((p) => read(p) !== null);
      if (hit === undefined || seen.has(hit)) continue;
      seen.add(hit);
      queue.push({ path: hit, chain: [...chain, hit] });
    }
  }
  return out;
}

const realRead = (p: string): string | null => {
  try {
    return readFileSync(join(WEB, p), "utf8");
  } catch {
    return null;
  }
};
const graph = (files: Record<string, string>) => (p: string) => files[p] ?? null;

describe("combined-summary-run.ts: what its import graph may reach", () => {
  it("the real graph of the run reaches no connector, body reader, approvals module, briefing-proposals, reply module, server action or finance write", () => {
    expect(reachViolations(RUN, realRead)).toEqual([]);
  });

  it("the walk really reaches the files the run uses (an empty walk would pass)", () => {
    const reached = new Set<string>();
    const spy = (p: string) => {
      const t = realRead(p);
      if (t !== null) reached.add(p);
      return t;
    };
    reachViolations(RUN, spy);
    for (const f of [RUN, READER, "lib/combined-deps.ts", "lib/briefing.ts"]) expect(reached.has(f), f).toBe(true);
  });

  it("the run and the reader are server-only code: both import server-only (a client bundle that imports them fails to build)", () => {
    for (const f of [RUN, READER]) expect(importsIn(f, realRead(f) as string).some((i) => i.spec === "server-only"), f).toBe(true);
  });

  it("the run opens companies only through the guards it is given and never builds its own lane or service client", () => {
    const text = realRead(RUN) as string;
    expect(text).not.toMatch(/getLaneClient|getLaneJobClient|createClient|service_role|SERVICE_ROLE|lane-router/);
    expect(text).not.toMatch(/\bfetch\(|globalThis/);
    // No company-specific or group wording in a key, kind or log field (spec 6.4).
    expect(text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/group/i);
  });

  // Bad samples: each must be reported.
  const run = (body: string, extra: Record<string, string> = {}) => reachViolations(RUN, graph({ [RUN]: body, ...extra }));
  it.each([
    ["a connector", 'import { x } from "@nichols/connectors/facade";'],
    ["the Google connector entry", `import { x } from "${GOOGLE_ENTRY}";`],
    ["the approvals module", 'import { propose } from "@nichols/approvals";'],
    ["an approvals subpath", 'import { wire } from "@nichols/approvals/wire";'],
    ["briefing-proposals", 'import { replyProposer } from "./briefing-proposals";'],
    ["a reply module", 'import { x } from "./reply-text";'],
    ["a reply module through the alias", 'import { x } from "@/lib/reply";'],
    ["a server-action file", 'import { x } from "../app/[laneId]/briefing-actions";'],
    ["the finance module", 'import { x } from "@nichols/finance";'],
    ["readBody from anywhere", 'import { readBody } from "./some-reader";'],
    ["readBody renamed on import", 'import { readBody as r } from "./some-reader";'],
    ["a namespace re-export of a body reader through a barrel", 'export * from "@nichols/connectors/facade";'],
    ["a computed dynamic import", "export const f = (m: string) => import(m);"],
  ])("fails on %s", (_n, body) => {
    expect(run(body).length).toBeGreaterThan(0);
  });

  it("fails on the same things reached one or two levels down, and names the chain", () => {
    expect(run('import { a } from "./a";', { "lib/a.ts": 'import { b } from "./b";', "lib/b.ts": 'import { x } from "@nichols/connectors/facade";' })).toEqual(["lib/combined-summary-run.ts > lib/a.ts > lib/b.ts > @nichols/connectors/facade (a connector)"]);
    expect(run('import { a } from "./a";', { "lib/a.ts": '"use server";\nexport async function act() { return 1; }' })).toEqual(['lib/combined-summary-run.ts > lib/a.ts > "use server"']);
    expect(run('import { a } from "@/lib/a";', { "lib/a.ts": 'export const w = (c: any) => c.schema("fin").from("entries").insert({});' })).toEqual(["lib/combined-summary-run.ts > lib/a.ts > a finance write"]);
    expect(run('import { a } from "./a";', { "lib/a.ts": 'export const w = (c: any) => c.schema("fin").rpc("fin_post_entry", {});' }).length).toBeGreaterThan(0);
    expect(run('import { a } from "./a";', { "lib/a.ts": 'import { readBody } from "./b";', "lib/b.ts": "export const readBody = 1;" })).toEqual(["lib/combined-summary-run.ts > lib/a.ts > readBody from ./b"]);
  });

  it("leaves type-only imports, a read of the fin schema, and the allowed imports alone", () => {
    expect(run('import type { X } from "@nichols/connectors/facade";\nimport type { Y } from "./briefing-proposals";\nimport { ok } from "./ok";', { "lib/ok.ts": 'export const ok = (c: any) => c.schema("fin").from("entries").select("*");' })).toEqual([]);
    expect(run('import { randomUUID } from "node:crypto";\nimport { combinedRequest } from "@nichols/briefing/domain";\nimport { combinedDeps } from "./combined-deps";')).toEqual([]);
  });
});
