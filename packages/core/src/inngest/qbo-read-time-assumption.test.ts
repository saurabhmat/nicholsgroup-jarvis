// T-332 U-9: the assumption behind the "read time" of a processing run (docs/specs/finance.md 18.3): a sync run started by a webhook is the only run
// that asks for a SUBSET of entity types (`objectTypes`), so the read-time rule leaves out every `trigger = 'webhook'` row. If a second place ever
// asks for a subset, a run of that kind would be counted as a whole read and the portal would show a read time that is too new. This test fails then.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "..", "..", "..", "..", "apps", "web");

const SKIP_DIRS = new Set(["node_modules", ".next", "e2e", "__snapshots__", "coverage"]);
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return SKIP_DIRS.has(name) ? [] : sources(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !/\.fixtures\.ts$/.test(name) ? [full] : [];
  });
}
/** The code of a file without // and block comments (a comment may name the event or the key). */
const code = (file: string): string => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** The argument text of every `connSyncRequested.create(` call (balanced parentheses). */
function createCalls(src: string): string[] {
  const out: string[] = [];
  for (let at = src.indexOf("connSyncRequested.create("); at !== -1; at = src.indexOf("connSyncRequested.create(", at + 1)) {
    let depth = 0;
    for (let i = at + "connSyncRequested.create".length; i < src.length; i++) {
      if (src[i] === "(") depth += 1;
      if (src[i] === ")" && --depth === 0) {
        out.push(src.slice(at, i + 1));
        break;
      }
    }
  }
  return out;
}

describe("T-332 U-9: only the QuickBooks webhook function asks for a subset of entity types, and it says trigger webhook", () => {
  const inngest = sources(HERE);

  it("in packages/core/src/inngest, a conn/sync.requested event with objectTypes is created in qbo-webhook-sync.ts only, and always with trigger \"webhook\"", () => {
    const withTypes = inngest.flatMap((f) => createCalls(code(f)).filter((c) => /\bobjectTypes\b/.test(c)).map((c) => ({ file: relative(HERE, f), call: c })));
    expect(withTypes.length).toBeGreaterThan(0);
    expect([...new Set(withTypes.map((w) => w.file))]).toEqual(["qbo-webhook-sync.ts"]);
    for (const w of withTypes) expect(w.call).toMatch(/trigger:\s*"webhook"/);
  });

  it("the event is not sent by name anywhere else (no second way to build it): the name appears in code only in events.ts", () => {
    const named = inngest.filter((f) => /["'`]conn\/sync\.requested["'`]/.test(code(f))).map((f) => relative(HERE, f));
    expect(named).toEqual(["events.ts"]);
  });

  it("the web app never asks for a subset of entity types", () => {
    const hits = sources(WEB).filter((f) => /\bobjectTypes\b/.test(code(f))).map((f) => relative(WEB, f));
    expect(hits).toEqual([]);
  });
});
