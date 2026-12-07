# T-378 build fix: the production build of the Monday row in Settings

## Why

The merge of T-378 (PR #110) did not deploy: Vercel reported "Deployment has failed" for the merge commit, so production kept the build before it and Settings showed no Monday.com row.

Cause: the Monday buttons (`apps/web/components/monday-connection-actions.tsx`, a client component) imported one constant, the table of fixed sentences, from `apps/web/lib/monday-connection.ts`. That module is server code (`lib/lane-modules.ts` → `lib/guards.ts` → `next/headers`; `@nichols/connectors/monday-settings` → `server-only`). `next build` refuses to put it in the browser bundle (55 errors, all from this one import). Typecheck, lint and Vitest pass on it, and nothing in `pnpm test` runs a build, so it was not seen before the merge.

## Changes

- `apps/web/lib/monday-action-text.ts` (new): the table of fixed sentences and its code type, with no imports.
- `apps/web/lib/monday-connection.ts`: takes the table from there and re-exports it (server callers and tests unchanged).
- `apps/web/components/monday-connection-actions.tsx`: imports the table from the new file.
- `apps/web/tests/client-server-boundary.test.ts` (new): a static check that no "use client" file under `apps/web` reaches `server-only` or `next/headers` through its value imports (followed through `@/…`, relative paths and the workspace packages' exports; a "use server" module is a boundary). It also asserts that the server module of the Monday row is detected as server code, so the check is known to see this chain.

No behaviour change, no SQL, no new dependency, no settings change.

## Tests

- `next build` of `apps/web` (into `.next-canary`, beside nothing running): failed with 55 errors on the merged commit `b6d53fd`, passes with this change (compiled, 45 static pages generated).
- `pnpm typecheck`, `pnpm lint`, `pnpm test` pass.
- The new boundary test, the directive test, and the Monday row tests pass (4 files, 30 tests).

## Risks and what needs a human

- Verified only by a local production build; the real proof is the Vercel deployment of this PR's merge showing "Deployment has completed".
- After the deploy: Pub K Group → Settings → Connections must show the row "Monday.com" (H-120).
- The definition of done does not run a production build. Until it does, the new static test covers this one class of failure only.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
