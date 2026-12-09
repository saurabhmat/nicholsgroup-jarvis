// Policy test: every workspace package may declare only the dependencies on its explicit allow-list, and vendor /
// network / DB SDKs may be declared only where the boundary rules allow importing them (security review H3).
// Adding a dependency means editing ALLOWED below, in the same PR, where a reviewer sees it.
// The lint rule `nichols/no-vendor-sdk` is the second layer: it stops the import even if a dependency sneaks in
// through a transitive install.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { VENDORS } from "@nichols/eslint-plugin";
import { ROOT, readJson, workspaceDirs } from "./lib-workspaces.mjs";

const CORE_ONLY = ["@nichols/core"];
/** package dir (repo-relative, "." = root) -> allowed dependency names (any of dependencies/devDependencies/peer/optional) */
const ALLOWED = {
  ".": ["@nichols/core", "@nichols/eslint-plugin", "@types/node", "eslint", "turbo", "typescript", "typescript-eslint", "vitest"],
  "apps/web": [
    "@nichols/approvals", // T-232: the Approvals page and route (propose/edit/approve through the module, never the writer)
    "@nichols/ai", // T-105: the assistant chat route (gate, tool loop, provider; the SDK stays inside packages/ai)
    "@nichols/brain", // T-210: the Inngest route wires the import-candidate purge job (@nichols/brain/jobs)
    "@nichols/briefing", // T-231: Home briefing domain (pure) and the briefing job's store
    "@nichols/connectors", // T-035: the /api/connect routes wrap @nichols/connectors/oauth (no vendor SDKs come with it)
    "@nichols/core",
    "@nichols/eslint-plugin",
    "@nichols/ui", // T-022
    "zod", // T-232: request body schema in the approvals route (no network or DB access; same major as core)
    "qrcode-generator", // T-394: draws the Signal link code (sgnl://...) as a QR picture IN THE BROWSER, so the link address never goes to a server or a third party; pinned exactly (2.0.4, released Aug 7, 2025), MIT, no dependencies, no install scripts, no network code
    "fflate", // T-220: reads a brain-folder .zip in the browser (D-39: never uploaded); pinned exactly, no dependencies
    "recharts", // T-301: the weekly invoices-and-payments bar chart (client component only; in the CLAUDE.md stack); pinned exactly (3.11.1), no install scripts in its tree (security review, Nov 27, 2026)
    "sanitize-html", // T-361: cleans a mail's HTML on the server (allow-list of tags, attributes and addresses) before it is drawn in a sandboxed frame; pinned exactly (2.18.2, released Nov 11, 2026), no install scripts in its tree; no DOM, no network
    "@types/sanitize-html", // T-361: its types (dev only), pinned exactly (2.16.2)
    "lucide-react", // T-379: the icons of the Tasks page (client components only; the same icon set as the ported dashboard); pinned exactly (1.78.0, released Nov 23, 2026, older than the minimum release age), no install scripts in its tree
    "@radix-ui/react-popover", // T-379: the filter menus and cell menus of the Tasks page; pinned exactly (1.3.1, released Oct 12, 2026), no install scripts in its tree (lockfile has no requiresBuild; the one `prepare` script, in aria-hidden, is not run for a registry package)
    "@radix-ui/react-dialog", // T-379: the item drawer of the Tasks page (a side sheet); pinned exactly (1.3.1, released Oct 12, 2026), same tree as the popover
    "@playwright/test", // T-018 end-to-end tests
    "@testing-library/dom", // T-216: component tests (same versions as packages/ui)
    "@testing-library/react", // T-216
    "axe-core", // T-226: accessibility check in the Playwright specs (dev only)
    "@tailwindcss/turbopack",
    "@types/node",
    "@types/react",
    "@types/react-dom",
    "eslint",
    "eslint-config-next",
    "jsdom", // T-216: component tests
    "next",
    "react",
    "react-dom",
    "tailwindcss",
    "typescript",
    "typescript-eslint",
    "vitest", // T-024: unit tests for lane loading, return paths and the proxy (same version as the workspace)
  ],
  "packages/ai": [...CORE_ONLY, "@anthropic-ai/sdk", "server-only", "zod"], // T-100; server-only: keeps the SDK out of client bundles; zod: strict tool argument schemas (T-101)
  // vendor SDKs join this list with their connectors (T-04x...); zod for the contract schemas, vitest for the kit (T-030)
  "packages/connectors": [...CORE_ONLY, "@nichols/signal-wire", "@composio/core", "msw", "server-only", "vitest", "zod"], // server-only: keeps the comms facade out of client bundles (T-255); msw: provider mocks for tests (T-034); @composio/core: pinned exactly, imported only in src/composio (T-219)
  // T-016/T-017: Supabase clients, only importable from the lane router and packages/core/src/auth (lint)
  "packages/core": ["@supabase/ssr", "@supabase/supabase-js", "inngest", "server-only", "zod"], // inngest: T-037
  // T-389: the Signal wire contract (strict schemas, request signing, the envelope normaliser). Its only dependency is zod (same pinned version as packages/ai and packages/connectors); node:crypto is built in.
  "packages/signal-wire": ["zod"],
  // T-389: the Signal bridge relay (an always-on service outside Vercel, spec docs/specs/signal.md 4.2). Only the wire package; node:http and fetch are built in and allowed in this folder by lint (SIGNAL_BRIDGE).
  "services/signal-bridge": ["@nichols/signal-wire"],
  "packages/eslint-plugin": ["@eslint-community/eslint-plugin-eslint-comments", "@nichols/core", "eslint", "typescript-eslint"],
  // T-022: shadcn/ui primitives and their test setup
  "packages/ui": [
    "@testing-library/dom",
    "@testing-library/react",
    "@types/react",
    "@types/react-dom",
    "class-variance-authority",
    "clsx",
    "jsdom",
    "react",
    "react-dom",
    "tailwind-merge",
  ],
  ...Object.fromEntries(
    ["admin", "approvals", "brain", "briefing", "calendar", "commitments", "comms", "documents", "finance", "memory", "notifications", "projects"].map((m) => [
      `packages/modules/${m}`,
      CORE_ONLY,
    ]),
  ),
  // T-211: the employee config schema (strict Zod, spec §3). zod has no network or DB access; same major as core.
  "packages/modules/brain": [...CORE_ONLY, "zod"],
  // T-232: approvals is the only module allowed to reach the connector write path (rule 5; lint limits
  // @nichols/connectors/write to this package); zod for the email payload schema.
  "packages/modules/approvals": [...CORE_ONLY, "@nichols/connectors", "server-only", "zod"], // server-only: the wiring never reaches a client bundle
};

/** same matching as the lint rule: "name", "name/sub", or "@scope/*" */
const matches = (/** @type {string} */ dep, /** @type {string} */ pattern) =>
  pattern.endsWith("/*") ? dep.startsWith(pattern.slice(0, -1)) : dep === pattern || dep.startsWith(`${pattern}/`);
const isUnder = (/** @type {string} */ dir, /** @type {string[]} */ prefixes) => prefixes.some((p) => dir === p || dir.startsWith(`${p}/`));
/**
 * A package may DECLARE a vendor SDK when it is under a permitted path or contains one (e.g. packages/core contains
 * the lane router); the lint rule then restricts the IMPORT to the permitted path inside it.
 */
const mayDeclare = (/** @type {string} */ dir, /** @type {string[]} */ prefixes) =>
  isUnder(dir, prefixes) || (dir !== "." && prefixes.some((p) => p.startsWith(`${dir}/`)));

const declared = (/** @type {string} */ dir) => {
  const pkg = readJson(join(ROOT, dir, "package.json"));
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies });
};
const DIRS = [".", ...workspaceDirs()];

test("every workspace package has an allow-list entry (and no stale entries)", () => {
  assert.deepEqual(Object.keys(ALLOWED).sort(), [...DIRS].sort());
});

for (const dir of DIRS) {
  test(`${dir}: declares only allow-listed dependencies`, () => {
    const extra = declared(dir).filter((dep) => !(ALLOWED[dir] ?? []).includes(dep));
    assert.deepEqual(extra, [], `add to ALLOWED in scripts/dependency-allowlist.test.mjs only after review`);
  });

  test(`${dir}: declares no vendor, network or DB SDK outside its permitted packages`, () => {
    const bad = [];
    for (const dep of declared(dir)) {
      for (const [pattern, allowedPrefixes] of Object.entries(VENDORS)) {
        if (matches(dep, pattern) && !mayDeclare(dir, allowedPrefixes)) bad.push(`${dep} (allowed only in ${allowedPrefixes.join(", ")})`);
      }
    }
    assert.deepEqual(bad, []);
  });
}

test("the allow-lists themselves never grant a vendor SDK outside its permitted packages", () => {
  const bad = [];
  for (const [dir, deps] of Object.entries(ALLOWED)) {
    for (const dep of deps) {
      for (const [pattern, allowedPrefixes] of Object.entries(VENDORS)) {
        if (matches(dep, pattern) && !mayDeclare(dir, allowedPrefixes)) bad.push(`${dir}: ${dep}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("@anthropic-ai/sdk is permitted only in packages/ai and nothing else network-capable is in connectors' lint exemptions", () => {
  assert.deepEqual(VENDORS["@anthropic-ai/*"], ["packages/ai"]);
  assert.ok(VENDORS["stripe"]?.includes("packages/connectors"));
  assert.ok(!VENDORS["stripe"]?.includes("packages/ai"));
});

test("T-219: @composio/core is pinned exactly to 0.27.0, declared only by packages/connectors, importable only in src/composio", () => {
  assert.deepEqual(VENDORS["@composio/*"], ["packages/connectors/src/composio"]);
  const owners = DIRS.filter((dir) => declared(dir).includes("@composio/core"));
  assert.deepEqual(owners, ["packages/connectors"]);
  const pkg = readJson(join(ROOT, "packages/connectors/package.json"));
  assert.equal(pkg.dependencies["@composio/core"], "0.27.0", "exact pin: no ^ or ~ (spec §8.6)");
});
