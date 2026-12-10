# Signal in the portal: tables, connector, Settings, the Messages page, sending (T-393 to T-398), and the go-live runbook (T-399)

Saurabh, Dec 9, 2026: "Robert also uses Signal Messenger, and he wants that Signal Messenger to be integrated in the messages section, where we were planning to get WhatsApp." and "He wants to send and receive messages and reply to the messages from the app."

This is the second of two parts. The first (PR #120) added the bridge that a hosting service runs. This one adds the portal side. **Nothing is switched on by merging it:** every company's settings, policy and `approvals_live` are untouched, so the Messages page keeps today's placeholder until the go-live steps (H-129) are done.

## Before merging: six database parts, in this order (H-128)

The routes and jobs call new database functions, so the parts must be in production first. Each is a gitignored file in `supabase/core/bootstrap/manual-migrations/` with a precheck, the part, a check and an undo:

| Order | Files | Adds |
|---|---|---|
| 1 | `part-56-T-393-*` | provider `signal`, the tables, row security, the policy fields, the secret store |
| 2 | `part-57-T-394-*` | the secret readers for the connector |
| 3 | `part-58-T-395-*` | the reader of the last health result |
| 4 | `part-59-T-396-*` | the three readers of the Messages page |
| 5 | `part-60-T-397-*` | the send action in the approval functions |
| 6 | `part-61-T-398-*` | find-or-create of a conversation for "New message" |

Part 60 replaces approval functions that mail, Teams and Monday sending also use. For every other action type the function text is unchanged apart from marked blocks; its check file proves this by checksum. No part changes a setting, a policy or `approvals_live`. Undo runs in the reverse order (61 first).

## What is in it

- **T-393** the `signal` section of the company settings, the policy fields `store_messenger_text` and retention days, the tables `comms.signal_conversations`, `comms.signal_messages`, `comms.signal_bridge_health`, row security (a person reads only what belongs to their own connection; the company's owner and administrators do not). Details: `.agent/pr/T-393.md`.
- **T-394** the connector `packages/connectors/src/signal` (signed requests to the bridge, secrets only from the Vault), a fake bridge for tests, and two Settings cards: "Signal bridge" (create the two secrets, shown once for copying into the hosting service) and "Your Signal" (link with a QR code, disconnect). Details: `.agent/pr/T-394.md`.
- **T-395** the route `/api/webhooks/signal` that takes signed batches from the bridge, and two jobs: a purge every 5 minutes and a daily health check. Details: `.agent/pr/T-395.md`.
- **T-396** the Messages page for a company and for the group, reading only from the database. Details: `.agent/pr/T-396.md`.
- **T-397** sending through the approvals module: one send per approved action, never a retry, a reconciler that only looks up. Details: `.agent/pr/T-397.md`.
- **T-398** the send route, the composer and "New message". Details: `.agent/pr/T-398.md`.
- **T-399** `docs/runbooks/enable-lane-signal.md`: the go-live order for Pub K Group, click by click, and how to undo each step. Its SQL files are gitignored (one holds the bridge's real address) and were proven on the local database only.
- **Railway settings** (`docs/runbooks/signal-bridge.md` steps 4, 6, 7; spec 4.4 row; `services/signal-bridge/README.md`; the runbook test in `services/signal-bridge/src/image.test.ts`): Railway no longer reads `railway.json` for a new service ("Config as Code is deprecated"), so the same values are set in Railway's dashboard and variables (`RAILWAY_DOCKERFILE_PATH`, `PORT`). With these settings the bridge built and passed Railway's health check on Dec 10, 2026.
- Also: one line in `docs/runbooks/signal-bridge.md` (the two secrets are never given to the hosting service's assistant) and backlog notes (H-126 progress, H-127 answered, T-399 done).

## Tests

- Database: `pnpm test:db` from a clean reset: 97 files, 6,311 tests pass.
- `pnpm typecheck` and `pnpm lint` for the whole repository pass (20 of 20 tasks each).
- Per task, by path: connectors 3,612 pass; approvals 490 pass; the Signal tests in `apps/web` (Settings cards, link routes, webhook, page, send route, composer) and the structure tests that read routes and pages pass; counts are in each task's note.
- The whole `pnpm test` is run by the repository's end-of-turn check.
- `services/signal-bridge` tests after the runbook change: 155 pass.
- **No local production build:** the build server did not have the memory for it (a capped attempt on Dec 10 was stopped before the server ran out). The check is Vercel's preview build of this branch, which must show success before the merge.

## Verified how

- **With fakes and the local database only.** No real bridge, no real Signal account, no production database.
- **Not seen in a browser** by anyone. No Playwright run: a browser run does not fit the build server's memory.
- **Not verified, only the go-live shows it:** a real link, a real message in either direction, the bridge on Railway talking to the portal.

## Reviews

No security review and no code review were run, on Saurabh's instruction of Dec 8, 2026. This change holds message text, a new inbound route reachable from the internet, and a new outward send. The lead recommends one security review before H-129. Where a reviewer should start: the row security and pgTAP 353 and 357; `packages/connectors/src/signal/webhook.ts` (checks before any write); `apps/web/lib/signal-send-api.ts` (order of the gates, the user from the session only); `packages/connectors/src/signal/writer.ts` (one send, no retry); the scan that the text reaches no log.

## Known gaps

- Notices about a bridge problem are raised as events, but the portal has no delivery of notices to people yet; a problem shows on the page and on the Settings card.
- Rate limits are per server instance.
- A conversation older than the person's newest 200 cannot be replied to.
- The line "messages were dropped by the bridge" stays while the bridge's counter is above zero.

## Risks

- Part 60 touches the approval functions every outward action uses. Its precheck refuses to run when production's functions differ from the repository's; its undo restores them.
- The device keys live on the hosting service's volume, not in the Vault (D-122, open).
- signal-cli is unofficial and Signal may stop it working at any time.

## Needs human

- H-128: the six parts above, before the merge.
- After the merge: the new jobs need a sync in Inngest.
- Go-live is separate (H-126, H-127, H-129, T-399).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
