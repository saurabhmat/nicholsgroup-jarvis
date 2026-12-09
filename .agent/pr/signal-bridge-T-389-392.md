# Signal bridge: the wire contract, the relay, the container image and the runbook (T-389 to T-392)

Saurabh, Dec 9, 2026: "Robert also uses Signal Messenger, and he wants that Signal Messenger to be integrated in the messages section, where we were planning to get WhatsApp." and "He wants to send and receive messages and reply to the messages from the app." and, on hosting: "See, I don't know how to get this bridge server set up and done. I don't have any technical knowledge about it, so you have to help me or find an alternate way to get this thing done using our Supabase, Vercel, or whatever we are using right now."

This is the first of two parts. It adds the always-on "bridge" that a hosting service (Railway, D-128) builds from this repository. **It changes nothing in the portal:** no file under `apps/web`, no SQL, no setting. The portal side (tables, connector, Settings card, the page, sending) is T-393 to T-398.

## What is in it

- **Plan:** `docs/specs/signal.md`, Phase B21 in `docs/backlog.md` (T-388 to T-399, D-121 to D-128, H-126 to H-129), the conflicts in `docs/plan-review.md`.
- **T-389** `packages/signal-wire`: the shapes of every request, answer and event between portal and bridge, the signing (two secrets per company, a 60 second window, one-time nonces) and the normaliser that turns signal-cli's messages into the portal's events (view-once text, numbers, receipts, typing and attachments are dropped). A fake signal-cli for tests. Details: `.agent/pr/T-389.md`.
- **T-390** `services/signal-bridge`: the relay. Signed requests only; link with a QR code; send exactly once per approved action; contacts and groups without numbers; health; it starts and watches signal-cli (on 127.0.0.1 only) and ends itself when it cannot work, so the hosting service restarts it. Secrets come only from the hosting service's variables. Details: `.agent/pr/T-390.md`.
- **T-391** the incoming side: one event stream from signal-cli, a queue on the volume (an event counts only once it is on disk), signed delivery to the portal with retries for 72 hours, each event once. Details: `.agent/pr/T-391.md`.
- **T-392** the image (`services/signal-bridge/Dockerfile`, signal-cli 0.14.11 with its checksum checked, a non-root service user), Railway's settings file (`services/signal-bridge/railway.json`) and the click-by-click runbook `docs/runbooks/signal-bridge.md`. Details: `.agent/pr/T-392.md`.
- Outside those folders: `pnpm-workspace.yaml` gains `services/*` (lockfile updated); two lines in `scripts/dependency-allowlist.test.mjs`; `packages/eslint-plugin/src/config.js` allows `node:http`, `node:https`, `fetch` and `node:child_process` in `services/signal-bridge` only, and `process.env` in its `main.ts` only (tests in `config.test.js`).

## Tests

- `@nichols/signal-bridge`: 155 pass in 11 files (typecheck and lint clean). `@nichols/signal-wire`: 68 pass. `@nichols/eslint-plugin`: 536 pass. `node --test scripts/*.test.mjs supabase/core/seed/*.test.mjs`: 232 pass. `@nichols/connectors`: 3,439 pass, 8 skipped (run after the last change under `packages/`).
- `pnpm install --frozen-lockfile`: the lockfile is up to date.
- The whole repository once at the end: `pnpm typecheck` and `pnpm lint` pass (20 of 20 tasks each). `pnpm test`: every package passes; in `apps/web` 4,733 passed and 2 failed, both left behind by T-387 (PR #119, already on `main`), not by this change. Both are fixed here (next section) and pass when rerun (50 of 50 in the two files).
- No production build of the portal was run: no source file of the portal changed (two test files only).

## Two portal tests left failing by T-387, fixed here

The whole suite was not rerun before PR #119 (Saurabh's instruction of Dec 8), and two tests on `main` have failed since:
- `apps/web/components/shell-snapshot.test.tsx`: the stored picture of a company page still had the company list's old addresses (`/<company>/finance`). Updated; the only difference is those addresses (now `/<company>`), checked.
- `apps/web/tests/navigation-levels.test.ts`: a text check for "no `fetch(` in the shell" also matched `router.prefetch(`. It now looks for a bare `fetch(` and pins that the one `prefetch(` sits inside the effect.

## Verified how

- **With fakes only:** everything the relay does with Signal (the fake signal-cli, a fake portal, a fake clock). No Signal account, number or link was used anywhere.
- **For real, on the build server:** the image was built with Docker and started with no account and no link: `/healthz` answered; the relay and signal-cli ran as a non-root user; signal-cli 0.14.11 accepted the options the relay passes; a stop took under a second; a second start on the same directory came up. The image, container and build cache were removed afterwards.
- **Not verified, only Saurabh's first Railway deployment shows it:** that Railway builds from the repository root with this Dockerfile, reads the settings file from `/services/signal-bridge/railway.json`, hands the volume over in a way the entry program can take, and how much memory the service uses.
- **Not verified, only the go-live (H-129) shows it:** a real link, a real message in either direction, what signal-cli reports when the phone unlinks the device.

## Reviews

No security review and no code review were run, on Saurabh's instruction of Dec 8, 2026. This service will hold the keys of a real Signal account and is reachable from the internet; the lead recommends one security review before H-129 (asked in T-399's note). Where a reviewer should start: `packages/signal-wire/src/signing.ts` (signature, window, nonce cache), `services/signal-bridge/src/server.ts` (everything is checked before anything else happens), `cli-client.ts` (the list of methods the relay may call; registering or unregistering an account must be impossible), `log.ts` (nothing that identifies a person or a message is logged), `entrypoint.sh` (root only to hand `/data` to the service user).

## Risks

- **Merging this deploys nothing useful by itself.** The Railway project Saurabh created builds `main` its own way and fails until step 4 of H-126 points it at the settings file. After H-126 the bridge runs with no company and no keys (it starts no signal-cli) until H-129.
- signal-cli is unofficial and Signal does not support linked programs of this kind (spec 17). The portal never registers an account and never sends without the person's own click (T-397, T-398).
- The device keys will live on the hosting service's volume, not in the Vault (D-122, open; conflict with rule 4 written in `docs/plan-review.md`).
- A merge that touches `services/signal-bridge/**` or `packages/signal-wire/**` redeploys the bridge once it is set up: from then on such merges are production changes to the bridge.

## Needs human

- H-126 steps 4 to 9 after this is merged (the settings file path, the volume, two variables, Deploy, Generate Domain, tell the lead the address).
- D-122 to D-128 (defaults in use), H-127 (Robert's own yes), the review question above.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
