# Spec — Messages: Signal in the portal (T-388)

Status: proposed (planner output for T-388, Dec 9, 2026). Adds Phase B21 (T-389 – T-399), decisions D-122 – D-126 and human items H-126 – H-129 to `docs/backlog.md`, and three open conflicts to `docs/plan-review.md`. Nothing here is approved until Saurabh approves the tasks; nothing goes live until Robert's own yes (H-127).
Brief: `.agent/tasks/T-388-plan-brief.md`. Read `CLAUDE.md` (rules 1 – 13), `docs/specs/messages.md` (Teams: the model for a per-person message connection and for sending), `docs/specs/approvals.md` and `docs/specs/interface-round-2.md` Part 2 (the `texts` page) first.

**Vendor facts.** Every fact about Signal and signal-cli in this spec was checked on the web by the lead on Dec 9, 2026 (the brief, "Facts the lead checked"). The planner had no web access and adds no vendor fact from memory. Facts marked **(to be confirmed)** must be checked by the builder against the signal-cli documentation (its README, man page `signal-cli-jsonrpc(5)` and wiki) on the day of the build, and the PR says what was found. Facts marked **(not checked)** are unknown to everyone and are risks (section 17).

## 1. Purpose

Saurabh, Dec 9, 2026 (verbatim): "Robert also uses Signal Messenger, and he wants that Signal Messenger to be integrated in the messages section, where we were planning to get WhatsApp. How is it possible to add Signal Messenger in the app?" and "He wants to send and receive messages and reply to the messages from the app."

The third entry under Messages (key and segment `texts`, today "Messages are not set up yet") shows the signed-in person's own Signal conversations from the day their Signal account was linked to the portal, and lets them reply in a conversation and start a message to a contact. Every send is the person's click on the exact text (approvals). The person sees only their own Signal; no administrator, no other member of the company and no AI sees it.

## 2. Scope and out of scope

**In scope (first version):**
- One Signal account per person per company (`signal.max_accounts_per_person`, default 1), linked as a **linked device** of the person's account by scanning a QR code with the phone (Signal → Settings → Linked devices → +). The phone stays the primary device.
- One-to-one and group conversations, **text only**, from the day of linking (Signal hands a message to a linked device once; older history is not available).
- Messages the person sends from the phone or Signal Desktop appear too (the sync copy the linked device receives).
- Reply in a conversation; a new message to one contact the linked device knows (a contact with a Signal account id). Each send through `packages/modules/approvals`, one recipient or one group per send.
- Attachments: a line "Attachment: open Signal on your phone" in place of the file. The portal never downloads, keeps or shows a file.
- Disappearing messages honoured (text deleted when the timer ends); view-once never kept nor shown; "delete for everyone" deletes the kept copy; an edit replaces the text.
- The company page (`/<CODE>/texts`) and the group page (`/group/texts`), the iPhone layout.
- The Signal bridge (section 4): a small always-on service outside Vercel, its container files and runbook. Operating it is a human step (H-126, H-129).

**Out of scope (first version):**
- Reactions (not shown; D-126), stickers shown as "Sticker: open Signal", polls, stories, payments, calls (the page offers no call button: Signal has no link that starts a call from a web page; not checked whether one exists).
- Read receipts and typing signals: never sent by the portal. Delivery receipts are part of how every Signal device works; whether signal-cli sends them by itself is **(to be confirmed)** and is accepted either way.
- Sending attachments, mentions, quotes ("reply to this message" in Signal's sense), edits or deletes of the person's own messages, reactions.
- Registering a Signal account, changing the profile, PIN, blocking, joining or leaving groups, accepting message requests. The bridge refuses every such method (section 6.3).
- Bulk or automatic sending of any kind. No AI-written text (section 11).
- Signal content anywhere but this page: not on Home, not in the briefing, not in search, not to Claire or the assistant, not in notifications.
- WhatsApp (T-348). The page keeps a place for it (section 9.1); nothing here builds it.
- The portal registering or holding a "business" Signal number: Signal has none (brief).

## 3. Rules applied

- **Rule 1:** every table has `lane_id`; every route, job, function and cache entry takes `laneId`; DB clients only from the lane router. The bridge serves several companies; each company has its own pair of secrets with the bridge and the bridge refuses a request of one company about another company's connection (section 4.3).
- **Rule 2:** the bridge's address, which features are on, how many accounts per person, who may link, live in `lane_config.signal`; keeping text and how long live in `core.lane_policies`. No company name, number or id in code.
- **Rule 3:** the new tables come with `lane_id`, RLS and pgTAP (cross-company denial; another member of the same company cannot read; an administrator cannot read) in the same task (T-393).
- **Rule 4:** the portal calls the bridge only through `packages/connectors/src/signal`; the secrets between portal and bridge are in the Vault. **Conflict:** Signal's device keys cannot live in the Vault (section 5, D-122, `docs/plan-review.md`).
- **Rule 5:** the only write to Signal is `signal.message.send` through the approvals module (section 10). Linking and local unlinking are connection management, like a mail sign-in, and send no message.
- **Rule 6:** message text is kept only when the company's policy allows it, readable by the connection's owner alone, for the days the policy sets (section 7, D-123). Without that permission the page shows no conversation.
- **Rule 9:** message text, sender names, group names and contact names are untrusted (section 11).
- **Rule 10:** a fake signal-cli and a fake bridge, synthetic numbers (`+15550100` …) and names ("Alpha Co", "Test Person"). Never a real Signal account, number, account id or group id in code, tests or fixtures.
- **Rule 12:** agents never install, start or change the production bridge; they write the files and the runbook, Saurabh runs them (H-129).
- **Signal's Terms** (brief): they forbid unauthorized use, accounts created "through unauthorized or automated means", and "bulk messaging, auto-messaging, and auto-dialing". So: the portal never registers an account, never sends a word the person did not approve, never sends to more than one recipient or group per click, and rate-limits sends (section 10.6).

## 4. Architecture

### 4.1 Why a bridge

Signal has no interface for other programs. The one technical way is a program added as a linked device of the person's account, like Signal Desktop. The program is **signal-cli** (github.com/AsamK/signal-cli, "unofficial", GPL-3.0). It must run all the time: "The Signal protocol expects that incoming messages are regularly received", and its daemon delivers incoming messages as a stream (Server-Sent Events). The portal's hosting (Vercel functions, Inngest steps) runs only per request and cannot hold a process or a stream open. So a small always-on machine runs it: **the Signal bridge**.

```
 Robert's phone (primary)            Signal servers
          |  QR scan (link)                |
          v                                v
 +-------------------------- bridge machine (H-126) ---------------------------+
 |  caddy (TLS, :443)  -->  relay (ours, services/signal-bridge, :8080)          |
 |                            |  127.0.0.1 only (shared network namespace)      |
 |                            v                                                 |
 |                          signal-cli daemon --http=127.0.0.1:7583 (unmodified)|
 |                          data dir on the encrypted disk (keys, contacts)     |
 +-----------------------------------------------------------------------------+
          ^ signed requests (portal -> relay)      | signed POST (relay -> portal)
          |                                        v
   packages/connectors/src/signal          apps/web/app/api/webhooks/signal
   (Vercel: pages, routes, approvals)      (Vercel: ingest into the company's tables)
```

### 4.2 The pieces

| Piece | Where | What it does |
|---|---|---|
| signal-cli | upstream release, pinned version and SHA-256 in `services/signal-bridge/signal-cli.version`; run **unmodified** | `signal-cli --config /data daemon --http=127.0.0.1:7583` started without `-a` (several accounts; each request carries `account`). JSON-RPC at `POST /api/v1/rpc`, events at `GET /api/v1/events` (SSE, last 1000 events in memory, `Last-Event-ID` resumes), `GET /api/v1/check`. Java runtime 25 or later (brief); x86_64 Linux. Attachments: started with the option that skips downloading them (`--ignore-attachments`, **(to be confirmed)**; if it does not exist for the daemon, the relay deletes the attachment folder's files every minute and the runbook says so). |
| relay | new code in this repository: `services/signal-bridge` (a pnpm workspace package; `pnpm-workspace.yaml` gains `services/*`), Node 22+, TypeScript, `node:http`, no web framework | (a) accepts only signed requests from the portal (4.3); (b) reads the event stream and hands each event to the portal (6.2); (c) link start and status, send (once per action id), contacts and groups, health, local unlink (6.1); (d) holds the map connection id → Signal account (the phone number), so the number never leaves the bridge. Talks to signal-cli only over HTTP on 127.0.0.1. |
| shared wire contract | new package `packages/signal-wire` (Zod schemas of every relay request, answer and event; HMAC signing and checking; no other dependency) | imported by the relay and by the connector, so both sides check the same shapes |
| caddy | upstream image, pinned digest | TLS on 443 with an automatic certificate for the bridge's DNS name (H-126); forwards only `/v1/*` to the relay; nothing else is reachable from outside |
| connector | `packages/connectors/src/signal` | the portal's only way to the bridge (rule 4): guard, signed client, reader (link, contacts, groups, health), writer (send, only through approvals), reconciler |
| inbound webhook | `apps/web/app/api/webhooks/signal/route.ts` | checks the signature, finds the company and the connection, keeps or drops each event per the policy (section 7) |

**GPL-3.0.** signal-cli runs unmodified, as a separate process, from the upstream release. Our relay talks to it only over HTTP, does not link, import or ship its code, and is not a derivative of it. We do not distribute signal-cli (the container is built and run on our own machine). The runbook records the version and where it came from. State this in `services/signal-bridge/README.md`. Not legal advice: if the group ever distributes the image to others, ask a lawyer first.

### 4.3 Portal ↔ relay authentication

- **Two secrets per company per direction:** `to_bridge` (the portal signs, the relay checks) and `from_bridge` (the relay signs, the portal checks), 32 random bytes each, generated on the bridge by `relay pair --lane <CODE>` (prints them once, stores them in `/data/relay/lanes.json`, mode 0600). The operator pastes them into the portal: Settings → Connections → **Signal bridge** (owner or admin_technical, fresh step-up), stored in the Vault through a new definer function `core.signal_bridge_secret_store(p_lane, p_bridge_id, p_to, p_from)`; never shown again; Replace and Remove as for the Monday token (T-378). Never in a chat, a file in the repository or a Vercel variable.
- **Signature:** `HMAC-SHA256(secret, method + "\n" + path + "\n" + lane + "\n" + timestamp + "\n" + nonce + "\n" + sha256(body))`, hex, in `X-Signal-Signature`, with `X-Signal-Lane`, `X-Signal-Timestamp` (ms), `X-Signal-Nonce` (16 random bytes, base64url). Accepted within ±60 s; each nonce once (kept 120 s). Compared in constant time. Bodies at most 256 KB.
- **Per-company isolation in the relay:** each connection id is recorded with the company code it was linked for; a request signed by company A that names a connection of company B is refused (`403 wrong_lane`) before any signal-cli call. Test.
- **The relay calls the portal** only at `POST <portal origin>/api/webhooks/signal` (the origin is in the relay's config file, https only), signed with the company's `from_bridge` secret.
- Rotation: `relay pair --lane <CODE> --rotate` prints a new pair; the old pair works 10 minutes more; the operator replaces them in Settings (runbook).

### 4.4 Where it runs (H-126)

Default proposal: one small Linux x86_64 virtual machine with its own disk: 1 vCPU, at least 2 GB of memory (the Java runtime), 25 GB disk, Ubuntu 24.04 LTS, Docker with Compose, disk encryption at rest switched on (provider volume encryption, or LUKS on the data volume), a DNS name such as `signal-bridge.<one of the group's domains>`, the firewall open for 443 (and 80 for the certificate) from anywhere and 22 only from Saurabh's address, SSH by key only. Not Vercel; not the build server (1 core, 3.9 GB, restarts under memory pressure). Options, none chosen as a fact: Hetzner Cloud, DigitalOcean, AWS Lightsail, or any small virtual server the group already pays for; about 5 – 15 US dollars a month (not checked).

## 5. Keys (D-122; conflict with rule 4)

The linked device's keys, its Signal session state and its contact and group lists are signal-cli's own files in its data directory (on the bridge: `/data/signal-cli`, the volume on the encrypted disk). They change as messages flow, so they cannot be read from the Supabase Vault on each call or written back after it. **Rule 4 says tokens are read only from the Vault. This spec does not decide it:** it is D-122 and an open conflict in `docs/plan-review.md`.

Proposal (default of D-122): the Vault holds the secrets between portal and bridge (4.3); the Signal device keys stay on the bridge's encrypted disk. Consequences:
- **Who can read them:** anyone with root on the bridge machine (Saurabh, and the hosting provider's staff with console access) and anyone who gets a copy of the unencrypted volume. With the keys, a person can read every new message to Robert and send as Robert until the device is unlinked.
- **Backups: none.** The data volume is not backed up and not snapshotted (an old copy of Signal session state can break sessions, and a backup is one more copy of the keys). If the disk is lost: install again and link again from the phone; conversations kept in the portal (section 7) stay.
- **A stolen disk or a broken-into machine:** Robert unlinks at once from his phone (Signal → Settings → Linked devices → the device named "Nichols Portal" → Unlink); that ends the device's access at Signal. Then the operator rotates both secrets of every company (4.3) and rebuilds the machine. The runbook has this as its first page.
- **Moving the bridge:** never copy the data directory; on the new machine link again (runbook, section 14).
- The relay's own files (`lanes.json`, the queue, the send record) live on the same encrypted volume, mode 0600, owned by the service user.

## 6. The relay (`services/signal-bridge`)

### 6.1 Endpoints (all signed, all `POST` with a JSON body except health; all under `/v1/`)

| Endpoint | Body | Answer | Calls signal-cli |
|---|---|---|---|
| `/v1/link/start` | `{connection_id, device_name}` (device name fixed by the portal: "Nichols Portal") | `{attempt_id, link_uri, expires_at}` | `startLink` (no parameters) → `{deviceLinkUri}`; then, in the background, `finishLink {deviceLinkUri, deviceName}` → `{number, aci}` |
| `/v1/link/status` | `{connection_id, attempt_id}` | `{state: "waiting" | "linked" | "expired" | "failed", aci?, number_hint?}` (`number_hint` = the last two digits only) | none (reads the attempt) |
| `/v1/send` | `{connection_id, action_id, to: {kind: "direct", aci} | {kind: "group", group_id}, text}` | `{state: "sent", timestamp, results: [...]}`, or `{state: "already_sent", timestamp}` for an action id already sent, or `{state: "refused", code}` | `send {account, recipient: [aci]}` or `{account, groupId}`, `message`; result `{timestamp}` (brief); per-recipient results **(to be confirmed)** |
| `/v1/sent/lookup` | `{connection_id, action_id}` | `{state: "sent", timestamp} | {state: "not_sent"} | {state: "unknown"}` | none (reads the send record) |
| `/v1/contacts` | `{connection_id}` | `[{aci, name}]` (contacts with an account id only; at most 2,000; no numbers) | `listContacts` **(to be confirmed: field names)** |
| `/v1/groups` | `{connection_id}` | `[{group_id, name, member_count}]` (at most 500) | `listGroups` **(to be confirmed)** |
| `/v1/unlink-local` | `{connection_id}` | `{state: "removed"}` | removes the account's local data **(to be confirmed: the method; never `unregister`, never `deleteAccount`)**; the phone must still unlink the device |
| `GET /v1/health` | none (signed, body empty) | `{relay_version, program_version, program_released_on, program_check_ok, accounts: [{connection_id, state: "ok" | "unlinked" | "unknown", last_event_at}], queue: {pending, oldest_at, dropped_total}}` for the signing company's connections only | `GET /api/v1/check`, `listAccounts`/`version` **(to be confirmed)** |

- `program_released_on` is the release date of the pinned signal-cli version, written into `signal-cli.version` with the version and checksum when the version is changed (runbook).
- The relay answers fixed codes, never signal-cli's own error text (it can echo numbers).

### 6.2 Incoming events

- The relay holds one stream `GET /api/v1/events` to signal-cli with `Last-Event-ID` resume, reconnecting with backoff (1 s to 30 s).
- **Normaliser** (in `packages/signal-wire`, so it is tested once): from each `receive` notification's `envelope` (`source`, `sourceNumber`, `sourceUuid`, `sourceName`, `sourceDevice`, `timestamp`; `dataMessage` with `timestamp`, `message`, `expiresInSeconds`, `viewOnce`, `mentions`, `attachments`, `contacts`; `syncMessage.sentMessage` with `destination`, `destinationNumber`, `destinationUuid`, `timestamp`, `message`, `expiresInSeconds`, `viewOnce`) it builds one of:

| Event `kind` | From | Carries |
|---|---|---|
| `message` | `dataMessage` from another person | `conversation` (`{kind:"direct", aci: sourceUuid}` or `{kind:"group", group_id, group_name?}`; group fields **(to be confirmed against the program's documentation by the builder)**), `author_aci`, `author_name` (untrusted, cut at 80 characters), `sent_at` (ms), `text` (cut at 10,000 characters, then "(cut; open Signal)"), `expires_in_s`, `attachment_count`, `flags` (`view_once`, `sticker`, `unsupported`) |
| `sent_elsewhere` | `syncMessage.sentMessage` (the person wrote on the phone or Desktop) | as `message`, with the conversation from `destinationUuid` or the group, author = self |
| `edit` | an edit of an earlier message **(to be confirmed: field names)** | `conversation`, `author_aci`, `target_sent_at`, new `text` |
| `remote_delete` | "delete for everyone" **(to be confirmed: field names)** | `conversation`, `author_aci`, `target_sent_at` |
| `unlinked` | the account can no longer receive (the device was removed on the phone) **(to be confirmed: how signal-cli reports it)** | `connection_id` only |

  Dropped in the relay, never forwarded: receipts, typing, reactions (D-126), stories, calls, profile and contact updates, `sourceNumber`, `destinationNumber`, `sourceDevice`, mentions' targets, contact cards, attachment names, ids and files. A view-once message is forwarded with `text: null` and the flag; its text never leaves the relay's memory.
- **Queue on disk** (`/data/relay/queue`, encrypted volume): each normalised event is written (fsync) before the stream position is acknowledged, with an `event_id` (`<connection_id>:<author_aci or self>:<sent_at>:<kind>`). No new dependency unless allow-listed (a file per event or `node:sqlite` if the pinned Node runs it without a flag; the builder decides and says so).
- **Delivery:** batches of at most 50 events per company, `POST /api/webhooks/signal`, signed. `200 {accepted: [event_id...]}` deletes those events from the queue. `4xx` other than 429: the batch is dropped with a count (`dropped_total`) and a log line with codes only. `429`, `5xx`, timeout, network error: retried with backoff (5 s doubling to 10 min), for at most 72 hours per event; after that the event is dropped and counted. The portal being down for less than 72 hours loses nothing; longer loses the oldest messages (shown on the page as "N Signal messages could not be delivered to the portal", from `dropped_total`).
- If the relay itself is down, signal-cli keeps only the last 1000 events in memory; more are lost. `restart: always` and the daily health job (section 12) are the guards.

### 6.3 What the relay may call (allow-list)

`startLink`, `finishLink`, `send` (with `recipient` of exactly one account id, or `groupId`; `message` only), `listContacts`, `listGroups`, `listAccounts`, `version`, the local data removal method of 6.1, and `GET /api/v1/check`, `GET /api/v1/events`. Anything else is refused by the relay's client before it is sent; a test enumerates `register`, `verify`, `unregister`, `deleteAccount`, `updateProfile`, `setPin`, `sendReceipt`, `sendTyping`, `sendReaction`, `remoteDelete`, `block`, `joinGroup`, `quitGroup`, `updateGroup`, `updateContact`, `addDevice`, `removeDevice`, `submitRateLimitChallenge` and refuses each. `send` with attachments, mentions, quotes, `editTimestamp` or more than one recipient is refused.

### 6.4 Send once

The relay keeps a send record per `action_id` on disk (14 days). A second `/v1/send` with the same `action_id` returns `already_sent` and the first timestamp, and never calls signal-cli again. A send whose signal-cli call timed out is recorded `unknown`; `/v1/sent/lookup` answers `unknown` and the portal's reconciler ends the action `failed` / `outcome_unknown` at its give-up time (section 10.4). Never a blind resend. Rate limits in the relay: one send per 2 seconds and 60 per hour per connection; above that `refused / rate_limited`.

### 6.5 Logging on the bridge

- Never logged: message text, names, phone numbers, account ids (ACI), group ids, the link URI, secrets, signatures.
- Logged: connection id, company code, event id hash, kind, counts, codes, durations, versions. Where a person must be told apart in a log, a keyed hash: `peer#` + the first 8 hex characters of `HMAC-SHA256(log_key, aci)` (`log_key` random per bridge, in `/data/relay`).
- signal-cli's own output: run without `-v`; Docker's log driver `local` with 3 files of 10 MB. Whether signal-cli prints numbers at its default level is **(to be confirmed)**; if it does, the relay starts it with its output sent to `/dev/null` except errors, and the runbook says so.

## 7. Data (rule 6; D-123)

### 7.1 Keeping text: options and default

Because a message reaches the linked device once, a conversation can be shown again only if its text is kept somewhere.
- **(a) default:** kept in the company's own database, readable only by the connection's owner (RLS, not by any administrator), only when the company's policy allows it (`core.lane_policies.store_messenger_text = true`), for the days the policy sets (`messenger_text_retention_days`, 1 – 365, default 90), then deleted by a job.
- (b) kept only on the bridge (a second store holding text outside the database's rules, backups and RLS; the page would call the bridge on every view). Not proposed.
- (c) not kept: the page shows "Signal messages are not kept for this company" and nothing else; reading and sending are off. This is what the code does while the policy flag is false.

Always, whatever the option: disappearing messages are deleted when the timer ends (`expires_at`; the page also hides a row whose `expires_at` has passed, before the job runs); view-once is never kept nor shown (a line "View-once message: open Signal on your phone"); "delete for everyone" deletes the kept text (the row stays as "This message was deleted"); an edit replaces the text (marked "Edited"); disconnecting deletes everything of the connection (7.4).

Supabase encrypts the database disk; the text column is not encrypted separately (an option for later, D-123 (a2): a per-connection key in the Vault, decrypted only inside an owner-checked function; about a day more).

### 7.2 `core.connections` (changes, T-393)

| Change | Notes |
|---|---|
| provider `signal` | added to the provider checks of `core.connections`, `core.oauth_states` (not used by Signal; only if the check is shared), `core.webhook_events` |
| `external_account_id` | the account's ACI (lower-case UUID) from `finishLink`; never the phone number. The D-23 index (`provider, lower(external_account_id)`) keeps one Signal account in one company. |
| `owner_user_id` | the person who linked; set once |
| `features` | `signal_read`, `signal_send` (booleans, always written) |
| `account_identity` or a new column `signal_number_hint text` | the last two digits only, for "Linked as the Signal account ending in 00"; the builder uses an existing display column if one fits |
| owner-only rule | extend `connections_owner_only_mail` (or its successor) to `signal` |
| `core.signal_connection_ids(p_uid, p_lane)` | definer, the one place "my Signal connections" is written (as `core.teams_connection_ids`): owner = p_uid, provider `signal`, lane in `allowed_lanes(p_uid, 'own_mail')`, `core.may_resolve(p_uid)`, AAL2 |
| admins | see a Signal row's health columns only (status, features, owner, times, last error), never `external_account_id` for this provider (a column rule or a view filter; the builder picks the smaller change and pgTAP proves it) |

At most `signal.max_accounts_per_person` counted Signal connections per person per company (trigger, as §22 of the Teams spec).

### 7.3 New tables (T-393)

**`comms.signal_conversations`**

| Column | Notes |
|---|---|
| `id uuid` pk, `lane_id text not null`, `connection_id uuid not null` | composite FK `(connection_id, lane_id)` to the connection; trigger: provider `signal` |
| `kind text` | `direct` or `group` |
| `peer_ref text not null` | direct: the other person's ACI (lower UUID); group: the group id (base64, at most 64 characters). Unique `(connection_id, kind, peer_ref)` |
| `title text` | the contact's or group's name as last received (untrusted, at most 80 characters); null when unknown |
| `last_message_at timestamptz`, `read_through timestamptz` | ordering and unread (portal-only; Signal's read state is never touched) |
| `created_at`, `updated_at` | |

**`comms.signal_messages`**

| Column | Notes |
|---|---|
| `id uuid` pk, `lane_id`, `connection_id`, `conversation_id` | composite FKs |
| `author text not null` | `self` or the author's ACI |
| `author_name text` | untrusted, at most 80 characters |
| `sent_at_ms bigint not null` | Signal's timestamp (the message's id together with the author); unique `(connection_id, conversation_id, author, sent_at_ms)` (dedupe of repeated events) |
| `sent_at timestamptz not null` | the same as a time |
| `body text` | null for view-once, attachment-only, deleted, or unsupported |
| `kind text` | `text`, `view_once`, `attachment_only`, `sticker`, `unsupported`, `deleted` |
| `attachment_count int` | 0 – 100 |
| `edited_at timestamptz` | |
| `expires_at timestamptz` | from `expiresInSeconds` and the time it was received (Signal starts the timer when read; the portal starts it at arrival, which is never later than Signal's) |
| `purge_after timestamptz not null` | `received_at + messenger_text_retention_days` |
| `via text` | `phone` (sync copy) or `portal` (sent through approvals) |
| `received_at timestamptz` | |

**`comms.signal_bridge_health`**: `lane_id` pk, `checked_at`, `reachable bool`, `program_version text`, `program_released_on date`, `queue_pending int`, `dropped_total int`, `last_error_code text`. No content, no number. Readable by the company's owner and admin_technical (the `connections` view); written by the service role.

### 7.4 RLS, functions, retention

- **Select** on `signal_conversations` and `signal_messages`: `connection_id = any (core.signal_connection_ids(auth.uid(), lane_id))` at AAL2. Nobody else: not an owner of the company, not admin_technical, not a member of another company. No insert, update or delete grant to `authenticated`.
- **Writers** (definer, `search_path` fixed, revoke from public):
  - `comms.signal_ingest(p_lane, p_connection, p_events jsonb)`: service role only; refuses when the company's `store_messenger_text` is false (returns `not_kept`, nothing written), when the connection is not an active `signal` row of that lane, or when an event is malformed; idempotent per event; applies `edit`, `remote_delete`; creates conversations; returns accepted ids.
  - `comms.signal_record_sent(p_lane, p_action)`: service role only; writes the verified outgoing message from the action before its text is purged (section 10.4).
  - `comms.signal_mark_read(p_lane, p_conversation, p_read_through)`: owner only; forward only; not more than 5 minutes ahead of `now()`.
  - `comms.signal_purge(p_lane)`: service role; deletes rows past `expires_at` or `purge_after`, and every row of a company whose `store_messenger_text` turned false.
  - `comms.signal_disconnect(p_lane, p_connection)`: deletes the connection's conversations and messages, invalidates open `signal.*` actions with their text purged; audited (ids only).
- **Audit rows** carry ids, kinds, counts and codes only.

## 8. Settings

### 8.1 `lane_config.signal` (new, strict, optional)

```ts
signal?: {
  enabled: boolean,                       // default false
  features: ("read" | "send")[],          // default ["read"]; "send" needs "read"
  max_accounts_per_person: int,           // 1..2, default 1
  link_roles: ("owner" | "admin_technical" | "viewer")[], // default ["owner"]; who may link their own Signal here
  bridge: { id: slug, url: httpsOrigin }, // the bridge this company uses; the secrets are in the Vault under the id
  show_in_group: boolean,                 // default true: the group's Messages page lists these conversations
}
```
- Read on every route, page and job through one read (`signalSettings(laneId)`); malformed or unreadable fails closed.
- `enabled: false` or a feature removed in a new version pauses the matching calls; the page says "Signal is paused for this company"; kept text stays until the retention job or a disconnect.
- `approvals.signal_step_up_max_age_s` (300 – 43,200, default 300; D-125) and the action type `signal.message.send` in `ACTION_TYPES`.

### 8.2 `core.lane_policies` (new columns)

`store_messenger_text boolean not null default false`, `messenger_text_retention_days int not null default 90 check (between 1 and 365)`; `write_actions_allowed` accepts `signal_send`. Changed only by operator files (T-399), never by an agent in production.

## 9. Pages and states

### 9.1 The company page `/<CODE>/texts`

The heading stays "Messages". A source bar at the top lists the sources the company has ("Signal" now; WhatsApp would be a second entry later); with one source the bar is not drawn and the page is the Signal view.

**Desktop:** two panes as the Teams page. Left: conversations of the person's own Signal connections in this company, newest first: initials avatar, title (untrusted text; "Unknown contact" when null; groups with a group icon), one-line preview (text cut at 120 characters, or the kind's line), time (ET), unread dot. "New message" button above the list (when sending is on). Right: the open conversation, newest at the bottom, "Load earlier" (50 per page), day separators, sender names in groups, "Edited", "This message was deleted", the attachment and view-once lines, the timer icon on a disappearing message. Composer at the bottom (section 10). Address `?conv=<conversation id>`.

**Phone:** the list fills the screen; a conversation opens full screen with a back arrow; the composer sticks above the keyboard; the Messages switch of T-346 stays at the top.

**Freshness:** no push. While the page is visible it reads its own database every 15 seconds (paused when the tab is hidden; on focus at once): `GET /api/lanes/<CODE>/texts/updates?since=<cursor>` (database only; 12 a minute per person). Nothing is fetched from the bridge for reading; the bridge is asked only for health (cached 60 s), contacts and groups (on "New message"), link status and sends.

**States** (each a fixed text; none shows an empty list on an error):

| State | Shown | Who |
|---|---|---|
| Signal not set up for this company (`signal` missing or not enabled) | today's placeholder "Messages are not set up yet" | everyone |
| Text not kept (`store_messenger_text` false) | "Signal messages are not kept for this company, so they cannot be shown here." | everyone |
| Set up, not linked, person may link | "Link your Signal" button → the QR flow (9.3) and one line: "Your Signal messages will be read by the portal's Signal bridge from the day you link it. Only you can see them here." | people in `signal.link_roles` |
| Set up, person may not link | "Signal is not available for your role in this company." | others |
| Linked, no message yet | "No Signal messages since you linked on <date>." | owner of the connection |
| Linked | the conversations | owner |
| Bridge cannot be reached (health or a call failed) | the kept conversations, and a band "The Signal bridge cannot be reached. New messages will appear when it is back." Sending off with that reason. | owner |
| Unlinked from the phone (`reconnect_required`) | band "Signal was unlinked from your phone. Link it again to receive new messages." with the button; kept conversations stay until retention or Disconnect | owner |
| Program too old (`program_released_on` older than 90 days) | band "The Signal bridge needs an update. Messages may stop arriving." Sending off. From 60 days: the same band in amber for owner and admin_technical on Settings only. | owner; admins on Settings |
| Messages dropped (`dropped_total` grew) | "N Signal messages could not be delivered to the portal. Check Signal on your phone." | owner |
| Paused (`enabled` false after linking) | "Signal is paused for this company." | owner |

### 9.2 The group page `/group/texts`

Lists the person's own Signal conversations from every member company with `signal.enabled` and `show_in_group`, merged by last message time, each row with its company's name. A click opens the conversation in its company's page (`/<CODE>/texts?conv=<id>`), where reply happens (D-126 item 3, default; as D-110 (a) did for mail). A company with Signal not set up is silent; a linked company whose bridge cannot be reached shows one line. Without any Signal anywhere the group page keeps its placeholder.

### 9.3 Linking (Settings and the page)

Settings → Connections → **"Your Signal"** (shown when `signal.enabled` and the person is in `link_roles`), and the page's "Link your Signal" button, both start the same flow at AAL2 with a fresh step-up:
1. `POST /api/lanes/<CODE>/texts/link` creates a `pending` `signal` connection owned by the person (refused at the limit) and calls `/v1/link/start`.
2. The page draws `link_uri` as a QR code in the browser (a pinned QR library, allow-listed; the URI never goes to a third party, never logged, not stored) with the steps: "On your phone: Signal → Settings → Linked devices → + → scan this code." and a countdown.
3. The page asks `GET .../texts/link?attempt=` every 2 seconds (at most 3 minutes). `linked` → the connection becomes `active` with the ACI and the hint; `expired` → "The code expired. Start again."; the pending row is deleted.
4. Settings shows "Linked as the Signal account ending in NN on <date>", Disconnect, and the bridge's health line.

**Disconnect** (owner, AAL2): `/v1/unlink-local`, then `comms.signal_disconnect`, connection `disconnected`; the page then says: "Also remove 'Nichols Portal' on your phone: Signal → Settings → Linked devices." (only the phone really ends the link).

**Signal bridge card** (Settings → Connections, owner and admin_technical, when `signal.enabled`): bridge id and address from settings, "Secrets stored" yes or no, Paste secrets / Replace / Remove (fresh step-up), Check now (health), last health result. No message data.

## 10. Sending (rule 5)

### 10.1 Action type

| Type | Target (hashed, kept) | Payload (purged at every terminal state) | Feature | Policy class |
|---|---|---|---|---|
| `signal.message.send` | `{conversation_id, client_request_id}` | `{text}`: 1 – 2,000 characters after trimming, NFC, no control characters except newline and tab (Signal's own long-text limit is **(to be confirmed)**; 2,000 is our bound) | `send` on the company and `signal_send` on the connection | `signal_send` |

A new message to a contact: the route first finds or creates the direct conversation row for the contact's ACI (from `/v1/contacts`, live), so the target is always a conversation id and no number or name enters `act.*`. One recipient or one group per action.

### 10.2 SQL (T-397)

As Teams (`docs/specs/messages.md` 10.2) and Monday (T-381): `act.is_allowed_type` adds the type; `write_actions_allowed` accepts `signal_send`; `act.type_allowed` maps it; `act.connection_ok` for provider `signal` (status `active`, feature `signal_send`); proposer, approver and claimer must own the connection; visibility of the action, its history and claim only to the connection's owner (extend `act.action_rows_visible` with `core.signal_connection_ids`); `store_outbound_drafts` required; `store_messenger_text` required; `act.purge_content` empties `payload.text` at every terminal transition and on supersede; one action per `(connection_id, client_request_id)`; step-up `approvals.signal_step_up_max_age_s` in `act.approve`; expiry 1 hour; `approvals_live` gates approve, claim and execute (never changed by an agent). pgTAP for every gate, the cross-company case and "another member of the same company cannot propose, approve or see it", and the deliberate update of the security approval test files (reason written in each).

### 10.3 One user step (`sendSignalMessage`, `packages/modules/approvals`)

Route `POST /api/lanes/<CODE>/texts/send` `{connectionId, conversationId, text, textSha256, clientRequestId}`; the one file outside the approvals package that names `sendSignalMessage` (lint rule and boundary test, as the Teams send route):
1. AAL2; `requireStepUp(signal window)`; the caller owns the connection; `signal.enabled`, `send` feature, connection feature; policy `signal_send`; `store_messenger_text`; `approvals_live`; the bridge healthy and not too old. A refusal names which gate is off.
2. The server normalises the text and checks `textSha256` from the browser (the bytes approved are the bytes shown).
3. Propose (`proposerKind: "user"`, `derivedFromRetrieved: false`) and approve with the hash in the same request: **pressing Send is the approval** of that exact text; recorded in `act.status_history` and the audit (ids, type, hash; never text).
4. Claim once, execute, verify, record, purge.

### 10.4 Execute, verify, failure states (writer and reconciler, `@nichols/connectors/write`)

- `prepare` re-checks company, connection brand, provider, owner = approver, hash, feature, the open claim.
- One call `/v1/send` with `action_id` = the action's id. `retry: false`.

| Bridge answer | Result |
|---|---|
| `sent` with `timestamp` and every recipient result a success **(to be confirmed: the result's shape for one recipient and for a group)** | `verified` (`result = {timestamp}`); `comms.signal_record_sent` writes the message (`via: portal`) before the text is purged |
| `sent` with a recipient failure (for example an unregistered or blocked recipient) | `failed` / `recipient_failed`, "Signal did not deliver it to <title>. Check Signal on your phone." |
| `already_sent` | `verified` (`already_applied`), recorded once (the unique key of 7.3) |
| `refused` (`rate_limited`, `unlinked`, `bad_recipient`, `too_long`) | `failed`, nothing sent; fixed text per code |
| timeout, network error, 5xx | no retry; `executing`; the `SignalReconciler` (registered with `action.reconcile_stuck`) asks `/v1/sent/lookup`: `sent` → `verified`; `not_sent` → `failed` / `not_sent` (safe to send again); `unknown` or unreachable → stays, and at `reconcile_give_up_minutes` `failed` / `outcome_unknown`: "Outcome unknown: check Signal on your phone before sending again." |

The sync copy of a portal send does not come back to the sending device (a linked device does not receive its own sent messages as sync; **(to be confirmed)**), so verification is the bridge's answer and its send record, not a read-back from Signal. Stated as a limit (section 17).

### 10.5 What the person sees

Plain-text composer; "Send" and the line "Send posts this exact text to Signal as you (logged)." On desktop Ctrl/Cmd+Enter sends and Enter is a newline; on the phone only the button sends. States: Sending… → Sent / Not sent (reason; the text stays in the composer) / Outcome unknown. The composer is replaced by one line when a gate is off ("Sending is not switched on for Signal in this company", "Unlock sending with your authenticator code", "The Signal bridge cannot be reached"). "New message": a searchable list of contacts and groups from the bridge (names as untrusted text, no numbers), then the same composer. No AI draft button.

### 10.6 Limits

Per connection: one send per 2 seconds and 60 per hour (route and relay, both); at most 20 open Signal actions per person; a double click gives one action and one bridge call (`client_request_id`).

## 11. Reading, AI and untrusted content (rule 9)

- Message text, author names, conversation titles, contact and group names are untrusted: drawn as plain text by React (no `dangerouslySetInnerHTML`; a scan test over `components/signal`), bidirectional control characters shown inert, links in text not made clickable in the first version (a URL is plain text: no link that acts), no image or preview fetched for anything in a message.
- **AI tools: none.** No assistant or Claire tool reads Signal; no `signal` category is added to `llm_allowed_categories` (default: none). A test pins that no tool in `packages/ai` names a `comms.signal_*` object and that the context builders read none.
- Nothing in a message, name or group changes a permission, a setting, a recipient or triggers an action. The inbound webhook only writes rows.
- Not in notifications, Home, the briefing or search.

## 12. Jobs (Inngest)

| Job | When | Does |
|---|---|---|
| `signal.health` | daily at 07:00 America/New_York, and on "Check now" | per company with `signal.enabled`: `GET /v1/health`; writes `comms.signal_bridge_health`; sets each connection `active` / `reconnect_required` (unlinked) / `degraded` (unreachable); notifies owner and admin_technical of the company through the existing notification path with content-free text when: unreachable, program older than 60 days ("update within 30 days") or 90 days ("too old"), a connection unlinked, `dropped_total` grew. No message content, no name, no number. |
| `signal.purge` | every 5 minutes | `comms.signal_purge` per company: disappearing past `expires_at`, retention past `purge_after`, everything when the policy no longer keeps text |
| `action.reconcile_stuck` | existing | `SignalReconciler` for `signal.message.send` |
| none | | no polling of the bridge for messages: the bridge pushes |

The inbound webhook is a route, not a job: it writes in the request (small batches) and answers the accepted ids; no Inngest event carries text.

## 13. Security notes

- Signal's end-to-end protection ends at the bridge for this device: the bridge decrypts Robert's messages. This is the sentence of H-127 and the reason for Robert's own yes.
- The bridge is the most sensitive machine of the project: no other service on it; updates (section 14); SSH by key; the relay's port not exposed except through Caddy; signal-cli on 127.0.0.1 only.
- The webhook trusts nothing but the signature: company from `X-Signal-Lane` must equal the connection's lane; events for a connection in another company, a disconnected connection or a company without kept text are dropped and counted (codes only).
- The connector's guard (every call): company brand, `signal.enabled`, feature, connection provider `signal` and owner = the session user for person requests, the bridge id and url from settings, the secrets from the Vault.
- Canary test: a canary text, name, number and ACI in fake events appear in no log line, audit row, error, Inngest event or response other than the owner's page data.
- Review depth: every task of this phase is app code (RLS, connectors and secrets, approvals) or the service holding the keys: full security and code review, fix all BLOCKER and HIGH. (Saurabh asked on Dec 8, 2026 to skip review passes for the work then remaining; this spec asks for them for Signal because of the keys and the messages; the lead decides with Saurabh and writes it in each PR.)

## 14. Operations (runbook `docs/runbooks/signal-bridge.md`, T-392)

- **Who:** Saurabh (or a person he names) runs every step on the machine; agents write files only.
- **Install:** clone the repository's `services/signal-bridge` folder (or copy the release bundle), fill `bridge.env` (portal origin, bridge id, DNS name), `docker compose up -d`, `relay pair --lane <CODE>`, paste the two secrets in the portal's Settings, Check now.
- **Update at least every month** (signal-cli: "releases older than three months may not work correctly"): change `signal-cli.version` (version, SHA-256 from the release page, release date), rebuild, restart; the stream resumes; Check now shows the new version. The daily job warns at 60 days and the page says "too old" at 90.
- **Unlink:** first from Robert's phone (Linked devices → Unlink), then Disconnect in the portal.
- **Move the bridge:** new machine, install, pair (new secrets), relink from the phone; never copy `/data/signal-cli`; then destroy the old disk.
- **Stolen or broken-into machine:** unlink on the phone at once; Remove the secrets in Settings; rebuild.
- **Logs:** what 6.5 says; `docker compose logs relay` shows codes and counts only.
- **Rotation:** `relay pair --rotate` each quarter and after any staff change.

## 15. Edge cases

- The same Signal account linked in a second company → refused (D-23 index); nothing stored; the relay's pending link is cancelled and its local data removed.
- A second account for the same person beyond the limit → refused with a fixed text.
- The QR code is scanned after it expired → `expired`; start again.
- A message arrives for a connection that was disconnected a minute ago → dropped (counted).
- The policy flag turns false → the next purge deletes every kept row of the company; the page shows "not kept"; the bridge still receives (the protocol expects it) and the webhook drops.
- A disappearing message with a timer of 5 seconds → stored with `expires_at`, hidden on the page after it, deleted by the next purge (at most 5 minutes later). Accepted: the database holds it at most 5 minutes after the timer; the option of not storing timers under N minutes is D-123's sub-question.
- An edit or a delete for a message the portal never kept → ignored.
- The same event delivered twice → one row (unique key).
- A group whose name changes → title updated on the next message with a name (to be confirmed which events carry it).
- A contact without an account id (number only) → not offered in "New message" ("Write to this contact in Signal on your phone").
- A message request from an unknown sender → shown as any message (Signal may hold it until accepted on the phone; **(not checked)** what a linked device receives).
- The portal is down for 3 days → the bridge queue holds up to 72 hours; older dropped with a count.
- The bridge clock is wrong → signatures fail (±60 s); health says `clock_skew`; runbook: enable time sync.
- Send pressed twice → one action, one bridge call.
- Send times out → reconciler and send record decide; never a resend.
- Two people in the same company each link their own Signal → each sees only their own.
- Robert removes the device on the phone → `unlinked` → band and relink button.

## 16. Acceptance tests (Given / When / Then)

All synthetic: a fake signal-cli (JSON-RPC and SSE, `services/signal-bridge/test/fake-signal-cli`) for the relay, and a fake bridge (MSW, `packages/connectors/src/signal/fake-bridge.ts`) for the portal. Numbers `+15550100` – `+15550199`, ACIs from a fixed synthetic list, names "Alpha Co", "Test Person".

1. **Signature.** Given a relay with company A's secrets, when a request is unsigned, signed with B's secret, older than 60 s, or repeats a nonce, then `401` and no signal-cli call.
2. **Per-company isolation.** Given connection X linked for company A, when company B signs a send for X, then `403 wrong_lane` and no signal-cli call.
3. **Method allow-list.** When any method of 6.3's refused list is attempted through the relay's client, then it is refused before any request.
4. **Link.** Given the fake answers `startLink` and then `finishLink` with a synthetic number and ACI, when the person links, then the page draws a QR code of the URI, the connection becomes `active` with the ACI and the last two digits, and no table, log or response holds the full number.
5. **Link in a second company.** Given that ACI linked in company A, when it is linked in company C, then refused, nothing stored.
6. **Inbound, kept.** Given `store_messenger_text` true, when the fake emits a direct message and a group message, then the relay delivers them, the portal stores two conversations and two messages, and the owner sees them.
7. **Inbound, not kept.** Given the flag false, when the same arrives, then nothing is stored and the page says "not kept".
8. **Privacy.** Given Robert and Saurabh (owner and admin_technical of company A) each with a Signal connection, then each sees only their own conversations; Saurabh's direct database read of Robert's rows returns none; a member of company B reads nothing of A; Saurabh's Settings shows Robert's row as health only, without the ACI.
9. **View-once, attachment, sticker.** Then the rows have no text and the page shows the fixed lines; the relay's queue file holds no view-once text.
10. **Disappearing.** Given `expiresInSeconds` 60, then the page hides it after 60 s and the purge deletes it.
11. **Delete for everyone and edit.** Then the kept text is gone ("This message was deleted"); the edit replaces the text ("Edited").
12. **Sync copy.** Given a `syncMessage.sentMessage`, then it is stored as the person's own message (`via: phone`).
13. **Portal down.** Given the webhook answers 503 for 10 minutes, then the relay retries and delivers everything once afterwards; given 73 hours, then the oldest events are dropped and the page shows the count.
14. **Send = approval.** Given `send` on, policy `signal_send`, `approvals_live`, a fresh step-up, when the person presses Send, then exactly one bridge `send`, the action `verified`, history proposed → approved → executing → verified by that person, `payload.text` empty, and the message in the conversation (`via: portal`).
15. **Double click.** Two requests with the same `clientRequestId` → one action, one bridge call.
16. **Unknown outcome.** Given the bridge times out after sending, when the reconciler runs, then `/v1/sent/lookup` says `sent` and the action is `verified` without a second send; given `unknown` until give-up, then `failed` / `outcome_unknown`.
17. **Gates.** With `approvals_live` false, without `signal_send`, without `store_messenger_text`, without the feature, with a stale step-up, with the bridge unreachable or too old: refused before any bridge call; the composer names the gate.
18. **Another member.** Another member of the same company cannot propose, approve or see a Signal action of Robert's connection (pgTAP and route).
19. **No bulk.** A send with two recipients or with an attachment is refused by the schema, the route and the relay.
20. **Untrusted text.** Given a message with HTML, a `javascript:` URL, bidi characters and 50,000 characters, then it is drawn as inert text, cut at 10,000, and no link is made.
21. **No AI.** No assistant tool and no context builder reads `comms.signal_*` (static test).
22. **Health.** Given the fake reports the device unlinked and a program released 95 days ago, when `signal.health` runs, then the connection is `reconnect_required`, the page shows both bands, sending is off, and the admins' notice holds no content.
23. **Disconnect.** Then the conversations and messages of the connection are deleted, open actions invalidated with text purged, and the page tells the person to unlink on the phone.
24. **Canary.** A canary text, name, number and ACI appear in no log, audit, error or event.
25. **Group page.** Given two companies with linked Signal, then `/group/texts` lists both companies' conversations with the company names, and a click opens the company page.
26. **Phone.** Render tests at 375 px: list, open conversation with back, sticky composer, QR page.

## 17. Risks and what is not known

- **Unsupported by Signal.** signal-cli is unofficial; Signal promises nothing; a protocol change can stop it until signal-cli is updated; an old version stops working (three months). **Not checked:** whether Signal has ever blocked this program or an account using it.
- **Not checked:** how long an idle linked device stays linked; what a linked device receives for message requests; attachment handling details; whether signal-cli keeps any message history in its data directory (the builder looks and the runbook says; if it does, the runbook adds a cleanup).
- The bridge decrypts Robert's messages: whoever controls the machine can read and send as him until unlinked (section 5).
- Messages arriving while the relay is down beyond signal-cli's 1000-event memory are lost; while the portal is down beyond 72 hours, dropped.
- Verification of a send is the bridge's word, not a read-back from Signal.
- Delivery receipts may be sent by signal-cli by itself (to be confirmed); read receipts never.
- Legal: Signal's Terms say nothing of other clients; this use is personal, by the account holder, approved message by message.

## 18. Open decisions (in `docs/backlog.md`)

- **D-122** keys on the bridge's disk (rule 4 conflict). Default: yes, as section 5.
- **D-123** keeping the text: (a) in the company's database, owner-only, policy flag, 90 days (default); (b) bridge only; (c) not kept. Sub-questions: retention days; text of disappearing messages with very short timers.
- **D-124** which company the connection belongs to. Default: the company where Robert links it, proposed Pub K Group (approvals live, drafts stored, the holder of the group's shared tools); options: Nichols Capital; the Personal lane `P` (architecture 5.1, not enabled today: a new company to set up).
- **D-125** how fresh the authenticator code must be for a Signal send. Default: 8 hours for the chosen company, as Teams and Monday (a settings value set by the operator file); the code default stays 5 minutes.
- **D-126** first-version scope: groups in (default yes); reactions not shown (default); reply from the group page (default no: the group page opens the company page).

## 19. Human items (in `docs/backlog.md`, "Needs human")

H-126 (the bridge machine), H-127 (Robert's own yes and Saurabh's answers to D-122 and D-123), H-128 (the database parts before each merge), H-129 (install the bridge, pair, settings, Robert links, the hand check).

## 20. Tasks

Phase B21 in `docs/backlog.md`, in build order: T-389 (wire contract and fake signal-cli) → T-390 (relay: requests, link, send, contacts, health) → T-391 (relay: incoming events, queue, delivery) → T-392 (container files and runbook) → T-393 (settings, policy, tables, RLS, pgTAP) → T-394 (connector, fake bridge, Settings: bridge secrets, link, disconnect) → T-395 (webhook, ingest, purge and health jobs) → T-396 (the page, company and group, read side) → T-397 (sending: SQL, writer, reconciler, approvals module) → T-398 (sending: route and composer) → T-399 (go-live hand-over: operator files and runbook; needs H-126, H-127). Every build task runs with the fakes and needs no human item.
