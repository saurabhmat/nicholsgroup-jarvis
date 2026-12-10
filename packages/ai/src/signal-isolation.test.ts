// T-396 (docs/specs/signal.md 11, CLAUDE.md rule 9): NOTHING from Signal reaches the AI. No assistant or Claire tool, no prompt and no context builder names a `signal` database object, and `signal` is not an
// allowed category. This is a static scan: every non-test source file of the AI package, of the brain module's tools and of the app's assistant and Claire tool files is read and must not contain a Signal
// database name. (The database holds the rows only for their owner at AAL2, and the Messages page is the only reader.) A tool that wants Signal in the future must change this test on purpose.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../..");
const FORBIDDEN = [/comms\.signal/i, /core\.signal/i, /\bsignal_(?:conversation|conversations|message|messages|ingest|mark_read|page_state|bridge|connection)/i, /signal-texts/i, /@nichols\/connectors\/signal/i, /["'`]signal["'`]/];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".next") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|md|json)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const web = join(ROOT, "apps/web/lib");
const files = [
  ...walk(join(ROOT, "packages/ai/src")),
  ...walk(join(ROOT, "packages/modules/brain/src")),
  ...readdirSync(web).filter((n) => /^(claire|assistant)[\w-]*\.ts$/.test(n) && !n.includes(".test.")).map((n) => join(web, n)),
];

describe("Signal never reaches the AI (spec 11)", () => {
  it("scans a real set of files", () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((f) => f.endsWith("tools/registry.ts"))).toBe(true);
    expect(files.some((f) => f.endsWith("claire-tools.ts"))).toBe(true);
  });

  it("no tool, prompt or context builder names a Signal database object, the Signal page or the connector", () => {
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const re of FORBIDDEN) if (re.test(text)) hits.push(`${f.slice(ROOT.length + 1)}: ${String(re)}`);
    }
    expect(hits).toEqual([]);
  });

  it("the scan itself would catch a Signal reader (non-vacuity)", () => {
    for (const sample of ["await db.schema('comms').from('signal_messages')", "client.rpc('signal_conversation_list')", "import x from '@nichols/connectors/signal-settings'", "category: 'signal'"]) {
      expect(FORBIDDEN.some((re) => re.test(sample)), sample).toBe(true);
    }
  });
});
