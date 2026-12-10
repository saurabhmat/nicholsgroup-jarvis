# Signal bridge (`@nichols/signal-bridge`)

A small always-on service: the relay (this package) starts `signal-cli` as a child process, talks to it only over HTTP on `127.0.0.1`, accepts signed requests from the portal and hands incoming events to the portal. Spec: `docs/specs/signal.md`. Click-by-click setup for people: `docs/runbooks/signal-bridge.md`.

## What is in the image

One image, built from the repository root: `docker build -f services/signal-bridge/Dockerfile .`

`tini` (process 1) -> `entrypoint.sh` (starts as root only to give `/data` to the service user, then drops to user 10001 for good) -> the relay (`node /app/dist/main.mjs`, one esbuild bundle of `src/` and `packages/signal-wire`) -> `signal-cli` (JVM build, Java 25 runtime).

- The version, the SHA-256 of the upstream release file and its release date are in `signal-cli.version` (currently 0.14.11). The build downloads exactly that file and stops if the checksum differs (`scripts/fetch-signal-cli.mjs`).
- The volume is mounted by the platform at `/data`; the image has no `VOLUME` line. Nothing is published but the platform's `PORT`.
- `railway.json` records the hosting settings (builder, Dockerfile path, watch paths, health check, restart policy). Railway does not read it: its settings page says "Config as Code is deprecated" and new services cannot use a config file (seen December 10, 2026), so the same values are set in Railway's dashboard and variables (`RAILWAY_DOCKERFILE_PATH`, `PORT`), runbook steps 4 and 6. `Dockerfile.dockerignore` keeps the build context small; the Dockerfile copies by name anyway.
- `bundle/` holds the build-stage tools (esbuild and zod) with a lock file; it is not a pnpm workspace package and nothing from it reaches the final image except the bundled code.

## Variables (names only; values are set in the hosting service, never in a file)

| Name | What |
|---|---|
| `PORT` | given by the hosting service |
| `SIGNAL_BRIDGE_ID` | the bridge id that is also in the company's `lane_config.signal.bridge.id` |
| `PORTAL_ORIGIN` | the portal's own https address (bare origin) |
| `SIGNAL_LANES` | the company codes this bridge serves, comma-separated; empty or missing serves no company |
| `SIGNAL_LANE_<CODE>_TO_BRIDGE` | that company's secret for requests from the portal (sealed) |
| `SIGNAL_LANE_<CODE>_FROM_BRIDGE` | that company's secret for requests from the bridge (sealed) |

## signal-cli and the GPL

signal-cli is licensed GPL-3.0. It runs unmodified, as a separate process, from the upstream release named in `signal-cli.version`. Our relay talks to it only over HTTP, does not link, import or ship its code, and is not a derivative of it. The image is built and run by the hosting service for the group's own use; we do not distribute it to anyone. Not legal advice: if the group ever gives the image to others, ask a lawyer first.

## Updating signal-cli

At least every three months (upstream: releases older than three months may not work correctly). Change the four lines `version`, `sha256`, `released_on`, `file` and `url` of `signal-cli.version` together (the checksum is on the upstream release page), open a pull request, and run the checks (`pnpm --filter @nichols/signal-bridge test`). After the merge the hosting service rebuilds by itself.

## Checks without Docker

`pnpm --filter @nichols/signal-bridge typecheck`, `lint` and `test`. The tests read the Dockerfile, `railway.json`, `signal-cli.version`, the entry program and the runbook (`src/image.test.ts`). A real image build and start (no Signal account) is a manual step done when the image changes; see `scripts/smoke.sh`.
