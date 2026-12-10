# Spec — Messages: Signal in the portal (T-388)

Status: proposed (planner output for T-388, Dec 9, 2026; revised the same day for a hosted bridge, D-128). Adds Phase B21 (T-389 – T-399), decisions D-122 – D-126 and D-128 and human items H-126 – H-129 to `docs/backlog.md`, and open conflicts to `docs/plan-review.md`. Nothing goes live until Robert's own yes (H-127).
Brief: `.agent/tasks/T-388-plan-brief.md`. Read `CLAUDE.md` (rules 1 – 13), `docs/specs/messages.md` (Teams: the model for a per-person message connection and for sending), `docs/specs/approvals.md` and `docs/specs/interface-round-2.md` Part 2 (the `texts` page) first.

**Vendor facts.** Facts about Signal and signal-cli come from two places: the lead's web check of Dec 9, 2026 (the brief, "Facts the lead checked") and the T-389 builder's reading of signal-cli's sources, version 0.14.11 (`.agent/pr/T-389.md`), marked **[src]**. Facts about Railway marked **[rw]** were read by the lead on Railway's own documentation on Dec 9, 2026 (pricing plans, volumes, healthchecks, variables, Dockerfiles, monorepo, config as code; list in 4.4); the Render figures come from other sites' pages and are not confirmed (D-128). The planner had no web access and adds no vendor fact from memory. **(to be confirmed)**: the builder checks it on the day of the build and the PR says what was found. **(the lead confirms)**: a label or setting of the hosting service the lead checks on the day Saurabh does the step. **(not checked)**: unknown to everyone; a risk (section 17).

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
- The Signal bridge (section 4): one container built from this repository and run by a managed container hosting service that deploys from GitHub by itself (D-128). Creating the service and typing its settings is a human step with click-by-click instructions (H-126, H-129); nobody operates a Linux machine.

**Out of scope (first version):**
- Reactions (not shown; D-126), stickers shown as "Sticker: open Signal", polls, stories, payments, calls (the page offers no call button: Signal has no link that starts a call from a web page; not checked whether one exists).
- Read receipts and typing signals: never sent by the portal (signal-cli is never started with `--send-read-receipts`). Delivery receipts are part of how every Signal device works; whether signal-cli sends them by itself is **(to be confirmed)** and is accepted either way.
- Sending attachments, mentions, quotes ("reply to this message" in Signal's sense), edits or deletes of the person's own messages, reactions.
- Registering a Signal account, changing the profile, PIN, blocking, joining or leaving groups, accepting message requests. The bridge refuses every such method (section 6.3).
- Bulk or automatic sending of any kind. No AI-written text (section 11).
- Signal content anywhere but this page: not on Home, not in the briefing, not in search, not to Claire or the assistant, not in notifications.
- WhatsApp (T-348). The page keeps a place for it (section 9.1); nothing here builds it.

## 3. Rules applied

- **Rule 1:** every table has `lane_id`; every route, job, function and cache entry takes `laneId`; DB clients only from the lane router. The bridge serves several companies; each company has its own pair of secrets with the bridge and the bridge refuses a request of one company about another company's connection (section 4.3).
- **Rule 2:** the bridge's address, which features are on, how many accounts per person, who may link, live in `lane_config.signal`; keeping text and how long live in `core.lane_policies`. No company name, number, address or id in code.
- **Rule 3:** the new tables come with `lane_id`, RLS and pgTAP (cross-company denial; another member of the same company cannot read; an administrator cannot read) in the same task (T-393).
- **Rule 4:** the portal calls the bridge only through `packages/connectors/src/signal`; the secrets between portal and bridge are in the Vault (and, on the bridge's side, in the hosting service's variables). **Conflict:** Signal's device keys cannot live in the Vault (section 5, D-122, `docs/plan-review.md`).
- **Rule 5:** the only write to Signal is `signal.message.send` through the approvals module (section 10). Linking and local unlinking are connection management, like a mail sign-in, and send no message.
- **Rule 6:** message text is kept only when the company's policy allows it, readable by the connection's owner alone, for the days the policy sets (section 7, D-123). Without that permission the page shows no conversation.
- **Rule 9:** message text, sender names, group names and contact names are untrusted (section 11).
- **Rule 10:** a fake signal-cli and a fake bridge, synthetic numbers (`+15550100` …) and names ("Alpha Co", "Test Person"). Never a real Signal account, number, account id or group id in code, tests or fixtures.
- **Rule 12:** agents never create, deploy, configure or change the production bridge service; they write the files and the runbook, Saurabh clicks through them (H-126, H-129). A merge to `main` that touches the bridge's files redeploys it (section 4.4): that is the same human merge step as for the portal.
- **Signal's Terms** (brief): they forbid unauthorized use, accounts created "through unauthorized or automated means", and "bulk messaging, auto-messaging, and auto-dialing". So: the portal never registers an account, never sends a word the person did not approve, never sends to more than one recipient or group per click, and rate-limits sends (section 10.6).

## 4. Architecture

### 4.1 Why a bridge, and why not on Vercel or Supabase

Saurabh, Dec 9, 2026 (verbatim): "See, I don't know how to get this bridge server set up and done. I don't have any technical knowledge about it, so you have to help me or find an alternate way to get this thing done using our Supabase, Vercel, or whatever we are using right now."

The lead's answer, in plain words:
- **Vercel and Supabase cannot hold it.** Signal has no interface for other programs; the one way is a program added as a linked device of Robert's account, like Signal Desktop. That program (signal-cli) has to stay connected to Signal all the time ("The Signal protocol expects that incoming messages are regularly received"), needs a Java runtime, and keeps key files on a disk that change with every message. Vercel and Supabase functions run for seconds, have no disk of their own and no Java. Inngest only starts those same functions. So one more service is unavoidable.
- **The alternative that needs no technical knowledge:** a container hosting service that works the way Vercel does: sign in with GitHub, pick the repository, and it builds and deploys by itself on every merge to `main`. No SSH, no Linux administration, no DNS, no TLS setup: the service gives the HTTPS address. Which service is D-128 (default Railway; Render as the fixed-price option).

```
 Robert's phone (primary)                         Signal servers
        |  QR scan (link)                               |
        v                                               v
 +----------------- hosting service (D-128), ONE container, ONE instance ---------------+
 |  HTTPS address given by the service (TLS ends at the service)                        |
 |        |                                                                              |
 |        v                                                                              |
 |  relay (ours, services/signal-bridge; listens on $PORT; also the supervisor)          |
 |        |  127.0.0.1 only                                                              |
 |        v                                                                              |
 |  signal-cli daemon --http=127.0.0.1:7583 (unmodified; a child process of the relay)   |
 |                                                                                       |
 |  volume mounted at /data:  /data/signal-cli (keys, contacts)  /data/relay (queue,     |
 |                            send record, account map, lock)                            |
 +---------------------------------------------------------------------------------------+
        ^ signed requests (portal -> relay)          | signed POST (relay -> portal)
        |                                            v
 packages/connectors/src/signal              apps/web/app/api/webhooks/signal
 (Vercel: pages, routes, approvals)          (Vercel: ingest into the company's tables)
```

**Why not the ready-made REST wrapper (D-127).** It is the same signal-cli in another box, without sign-in, without a way to push to the portal, and it offers every signal-cli command (registering and deleting an account included) to whoever reaches its port; our relay would be needed in front of it anyway. The relay hides what is behind it, so the portal side does not change if D-127 is ever answered (b).

### 4.2 The pieces

| Piece | Where | What it does |
|---|---|---|
| signal-cli | upstream release, pinned version, SHA-256 and release date in `services/signal-bridge/signal-cli.version`; run **unmodified** | started by the relay as a child process: `signal-cli --config /data/signal-cli --scrub-log daemon --http=127.0.0.1:7583 --ignore-attachments` without `-a` (several accounts; each request carries `account`); never `--send-read-receipts`. JSON-RPC at `POST /api/v1/rpc`, events at `GET /api/v1/events` (Server-Sent Events, `event:receive` with ids, the last 1000 events in memory; an unknown `Last-Event-ID` resends every kept event [src]), `GET /api/v1/check`. Its HTTP interface answers `421` unless the `Host` header is local and `415` unless the content type is `application/json` [src]. Java runtime 25 or later; x86_64 Linux. The builder of T-392 confirms that `--scrub-log` and `--ignore-attachments` are accepted by `daemon` in the pinned version (if `--ignore-attachments` is not, the relay deletes the attachment folder's files every minute and the PR says so). |
| relay | new code in this repository: `services/signal-bridge` (pnpm workspace package; `services/*` is in `pnpm-workspace.yaml` since T-389), Node 22+, TypeScript, `node:http`, no web framework | (a) **supervisor**: starts signal-cli, restarts it if it exits (at most 5 times in 10 minutes, then the relay exits so the platform restarts the whole container), passes stop signals on; (b) accepts only signed requests from the portal on `$PORT` (4.3); (c) reads the event stream and hands each event to the portal (6.2); (d) link start and status, send (once per action id), contacts and groups, health, local unlink (6.1); (e) holds the map connection id → Signal account (the phone number), so the number never leaves the bridge; (f) notices an unlinked device (6.2). Talks to signal-cli only over HTTP on 127.0.0.1. |
| shared wire contract | `packages/signal-wire` (built in T-389: Zod schemas, HMAC signing and checking, the normaliser; no dependency but `zod`) | imported by the relay and by the connector |
| container | `services/signal-bridge/Dockerfile` | ONE image, two processes: `tini` (or Node's own signal handling; the builder chooses) → the relay → signal-cli. Built with the **repository root as the build context**, so it can copy `packages/signal-wire` and the workspace files; the service is pointed at the Dockerfile through its Dockerfile Path setting (on Railway the service's Root Directory stays the repository root, because a Root Directory of `services/signal-bridge` would hide `packages/signal-wire` from the build; the exact label is **(the lead confirms)**). A per-Dockerfile ignore file `services/signal-bridge/Dockerfile.dockerignore` keeps everything else out of the build (if the platform's builder ignores that file, a note in the PR and a root `.dockerignore` that only affects Docker builds). The relay and signal-cli run as a non-root user. Railway's documentation says an image that runs as a non-root user may not be able to write to an attached volume **[rw]**, so the image's entry program starts as root for one thing only (give `/data` to the service user), then drops to that user before it starts the relay (`setpriv` or the builder's equal; never `RAILWAY_RUN_UID=0`, which would run everything as root). The volume at `/data`; no `VOLUME` line in the Dockerfile. No `ARG` for any of the variables of 4.3 (Railway hands service variables to the build as well **[rw]**; the build must not take them). |
| platform settings file | `services/signal-bridge/railway.json` | **Not read by Railway (lead, Dec 10, 2026):** Railway's service settings say "Config as Code is deprecated"; its documentation says new services cannot opt in and existing config files stop on 2027-01-01 (the replacement, `.railway/railway.ts`, is applied only with Railway's command-line tool, which Saurabh does not use). The same values are set in the dashboard (runbook `docs/runbooks/signal-bridge.md` steps 4 and 6: variables `RAILWAY_DOCKERFILE_PATH` = `/services/signal-bridge/Dockerfile` and `PORT` = `8080`, Healthcheck Path, restart policy, Watch Paths); the file stays as the record of those values. Keys as in Railway's "config as code" reference **[rw]**: `$schema` `https://railway.com/railway.schema.json`; `build.builder` = `DOCKERFILE`; `build.dockerfilePath` = `services/signal-bridge/Dockerfile`; `build.watchPatterns` = `services/signal-bridge/**`, `packages/signal-wire/**`; `deploy.healthcheckPath` = `/healthz`; `deploy.healthcheckTimeout` = 300; `deploy.restartPolicyType` = `ON_FAILURE`; `deploy.restartPolicyMaxRetries` = 10. No replica key (a service with a volume cannot have replicas). The file does not follow the Root Directory: in the service's settings its path is typed in full, `/services/signal-bridge/railway.json` (H-126). Values in the file win over the clicks, so H-126 needs few clicks. |
| connector | `packages/connectors/src/signal` | the portal's only way to the bridge (rule 4): guard, signed client, reader (link, contacts, groups, health), writer (send, only through approvals), reconciler |
| inbound webhook | `apps/web/app/api/webhooks/signal/route.ts` | checks the signature, finds the company and the connection, keeps or drops each event per the policy (section 7) |

**GPL-3.0.** signal-cli runs unmodified, as a separate process, from the upstream release. Our relay talks to it only over HTTP, does not link, import or ship its code, and is not a derivative of it. The image is built and run by the hosting service for the group's own use; we do not distribute it to anyone. The runbook records the version and where it came from. State this in `services/signal-bridge/README.md`. Not legal advice: if the group ever gives the image to others, ask a lawyer first.

### 4.3 Portal ↔ relay authentication

- **Two secrets per company, one per direction:** `to_bridge` (the portal signs, the relay checks) and `from_bridge` (the relay signs, the portal checks), 32 random bytes each, written as 64 hexadecimal characters.
- **Created in the portal, typed into the hosting service.** Settings → Connections → **Signal bridge** (owner or admin_technical, fresh step-up) → "Create secrets": the portal creates the pair, stores it in the Vault through `core.signal_bridge_secret_store(p_lane, p_bridge_id, p_to, p_from)`, and shows each value **once**, each with its variable name and a Copy button, and the line "Paste each into the bridge service's Variables page. They are not shown again." Replace creates a new pair the same way; the portal accepts and signs with the old pair for 30 more minutes (while the service redeploys), then forgets it. Remove deletes both. The secrets never go into the chat, an email, a file or the repository.
- **The relay reads them at start from environment variables:**

| Variable | Value |
|---|---|
| `SIGNAL_LANES` | the company codes this bridge serves, comma-separated, for example `PKG` or `PKG,NC` |
| `SIGNAL_LANE_<CODE>_TO_BRIDGE` | that company's `to_bridge` secret (43 characters of letters, digits, `-` and `_`: 32 random bytes as `generateSecret` of `packages/signal-wire` writes them; the relay accepts 43 to 128 such characters), one variable per company in `SIGNAL_LANES` |
| `SIGNAL_LANE_<CODE>_FROM_BRIDGE` | that company's `from_bridge` secret |
| `SIGNAL_BRIDGE_ID` | the bridge id that is also in `lane_config.signal.bridge.id` (a short slug, for example `bridge-1`) |
| `PORTAL_ORIGIN` | the portal's own https address (where `/api/webhooks/signal` is) |
| `PORT` | given by the hosting service; the relay listens on it |

  A missing or empty `SIGNAL_LANES` starts a relay that serves no company (only `/healthz` answers; every `/v1/*` request is refused): this is the state between H-126 and H-129. A missing or malformed variable for a listed company stops the relay at start with one log line naming the variable (never its value); the platform shows the deployment as failed. A change of a variable needs a redeploy, which the hosting service does by itself when a variable is saved **(the lead confirms for the chosen service)**.
- **Signature:** `HMAC-SHA256(secret, method + "\n" + path + "\n" + lane + "\n" + timestamp + "\n" + nonce + "\n" + sha256(body))`, hex, in `X-Signal-Signature`, with `X-Signal-Lane`, `X-Signal-Timestamp` (ms), `X-Signal-Nonce` (16 random bytes, base64url). Accepted within ±60 s; each nonce once (kept 120 s). Compared in constant time. Bodies at most 256 KB.
- **Per-company isolation in the relay:** each connection id is recorded with the company code it was linked for; a request signed by company A that names a connection of company B is refused (`403 wrong_lane`) before any signal-cli call. Test.
- **The relay calls the portal** only at `POST <PORTAL_ORIGIN>/api/webhooks/signal`, signed with the company's `from_bridge` secret.

### 4.4 Where it runs (D-128, H-126)

A managed container hosting service that deploys from GitHub by itself. Default **Railway** (usage-billed; the lead's estimate for this mostly idle bridge: roughly 5 to 15 US dollars a month, to be confirmed on the first bill); option **Render** (fixed 25 US dollars a month for 1 CPU and 2 GB, disk extra). Prices and limits are in D-128 with their source. Settings of the service (H-126):
- deploy from this repository's `main` branch; the Dockerfile path `services/signal-bridge/Dockerfile`; the build context the repository root;
- only redeploy when the bridge's files change (Railway calls this "Watch Paths", **(the lead confirms)**): `services/signal-bridge/**` and `packages/signal-wire/**`, so a portal merge does not restart the bridge;
- one volume, about 1 GB, mounted at `/data`;
- memory: at least 1 GB, 2 GB preferred (the Java runtime);
- health check path `/healthz`; restart on failure;
- a generated public HTTPS address (`<something>.up.railway.app` or `<something>.onrender.com`), which goes into `lane_config.signal.bridge.url` through the operator file of T-399; nothing in code.

The hosting company can technically reach the volume, and so Robert's Signal keys: one more supplier next to Vercel and Supabase (D-122, H-127).

**What Railway's own documentation says [rw]** (read Dec 9, 2026; where this list and another sentence of this spec differ, this list holds):
- **Price:** Hobby 5 US dollars a month, which includes 5 dollars of use; use is 10 dollars per GB of memory a month, 20 per vCPU a month, 0.15 per GB of volume a month, 0.05 per GB sent out. Hobby volumes up to 5 GB.
- **Volume:** one per service; no replicas with a volume; never two deployments on one volume, so **every redeploy has a short gap**; a deleted volume can be restored for 48 hours through a link Railway emails, and is gone for good after that; backups exist and are NOT switched on (section 5).
- **Health check:** asked only while a deployment starts (until the first `200`, at most 300 seconds), from the host name `healthcheck.railway.app`, on `PORT`; **not** asked afterwards. So `/healthz` answers whatever the `Host` header is, and a relay that is stuck must end itself (exit) for the restart policy to act: the platform does not notice a hung process.
- **Variables:** a new or changed variable is a staged change; nothing happens until "Deploy" is pressed. A variable can be **sealed** (its three-dot menu → Seal): its value is still given to the service but can no longer be shown in Railway's pages or read through its API, is not copied to other environments, and cannot be unsealed. The two secrets of each company are sealed (H-129).
- **Dockerfile:** found by the setting or by the variable `RAILWAY_DOCKERFILE_PATH`; here the settings file names it.
- **Pull request environments** are never switched on for this project (a second bridge must not exist).

### 4.5 One instance, restarts, redeploys and the volume

- **Exactly one instance, never two with the same keys.** Two copies of the same linked device would fight over the session state. Guards: (1) the service has one replica (on Railway a service with a volume cannot have replicas; on Render a service with a disk runs one instance (not confirmed; checked only if D-128 is answered (b))); (2) a lock file `/data/relay/instance.lock` with the instance's random id and a heartbeat every 30 s: at start the relay waits while another id's heartbeat is younger than 90 s (up to 5 minutes, then it exits with `second_instance` and the deployment fails), and only then starts signal-cli; (3) the runbook says never to raise the replica count and never to attach the same volume to a second service.
- **Health check:** `GET /healthz` (unsigned) answers `200 ok` when the relay runs and signal-cli answers `/api/v1/check`, else `503`; no details in it (the signed `/v1/health` has them). During the first start it answers `200` once the relay is up, so a deployment is not failed while signal-cli loads.
- **Restart:** the platform restarts the container when it exits or fails the health check; the relay restarts signal-cli inside it (4.2).
- **Redeploy** (a merge that touches the bridge's files, a changed variable): the old container stops, the new one starts with the same volume: keys, account map, queue, send record and stream position are kept. During the gap (about a minute, **(not checked)**) nothing is received; Signal's servers hold messages for an offline device for some time **(not checked how long)** and deliver them when it is back.
- **If the volume is deleted** (or the service is deleted, or moved to another hosting company): the keys are gone, so the link is lost. Robert links again from his phone (the page shows "Signal was unlinked"); older messages are whatever the portal already kept; events that were in the bridge's queue and not yet delivered are lost; send records are lost, so the reconciler ends any open send as `outcome_unknown`. The old device stays listed on Robert's phone until he removes it there.

## 5. Keys (D-122; conflict with rule 4)

The linked device's keys, its Signal session state and its contact and group lists are signal-cli's own files in its data directory (`/data/signal-cli` on the bridge's volume). They change as messages flow, so they cannot be read from the Supabase Vault on each call or written back after it. **Rule 4 says tokens are read only from the Vault. This spec does not decide it:** it is D-122 and an open conflict in `docs/plan-review.md`.

Proposal (default of D-122): the Vault holds the secrets between portal and bridge (4.3); the Signal device keys stay on the bridge's volume at the hosting service. Consequences:
- **Who can read them:** the hosting company (its staff and systems can technically reach the volume: one more supplier next to Vercel and Supabase); anyone who gets into the hosting account (so the account uses Sign in with GitHub, and GitHub has two-factor sign-in on); a person who can merge code to `main` that changes the bridge (so merges stay Saurabh's). With the keys, a person can read every new message to Robert and send as him until the device is unlinked. Whether the service encrypts volumes at rest is **(not checked)**; the lead checks the chosen service's statement on the day of H-126.
- **Backups: none.** The volume is not backed up or snapshotted where the service lets this be chosen (an old copy of Signal session state can break sessions, and a backup is one more copy of the keys). If it is lost: link again (4.5).
- **A broken-into hosting account or a leak at the hosting company:** Robert unlinks at once from his phone (Signal → Settings → Linked devices → the device named "Nichols Portal" → Unlink); that ends the device's access at Signal. Then the administrator removes and recreates the secrets in Settings, deletes the volume and creates a new one, and Robert links again. Unlinking on the phone is the step that ends the access: a deleted Railway volume can still be restored for 48 hours **[rw]**, and the keys on it are useless once the device is unlinked. The runbook has this as its first page.
- **Moving the bridge** (another service, another account): never copy the volume; create the new service, link again, then delete the old service and its volume (runbook).
- The relay's own files (account map, queue, send record, lock, log key) live on the same volume, readable by the service user only.

## 6. The relay (`services/signal-bridge`)

### 6.1 Endpoints (all signed, all `POST` with a JSON body except the two health reads; all under `/v1/` except `/healthz`)

| Endpoint | Body | Answer | Calls signal-cli |
|---|---|---|---|
| `/v1/link/start` | `{connection_id, device_name}` (device name fixed by the portal: "Nichols Portal") | `{attempt_id, link_uri, expires_at}` | `startLink` (no parameters) → `{deviceLinkUri}`; then, in the background, `finishLink {deviceLinkUri, deviceName}` → `{number, aci}` |
| `/v1/link/status` | `{connection_id, attempt_id}` | `{state: "waiting" | "linked" | "expired" | "failed", aci?, number_hint?}` (`number_hint` = the last two digits only) | none (reads the attempt) |
| `/v1/send` | `{connection_id, action_id, to: {kind: "direct", aci} | {kind: "group", group_id}, text}` | `{state: "sent", timestamp, results: [{type}]}` (one entry per recipient, no addresses), or `{state: "already_sent", timestamp, results}` for an action id already sent, or `{state: "refused", code}` | `send {account, recipient: [aci]}` or `{account, groupId}`, `message`; answer `{timestamp, results: [{recipientAddress, groupId?, type}]}`, `type` one of `SUCCESS`, `NETWORK_FAILURE`, `UNREGISTERED_FAILURE`, `IDENTITY_FAILURE`, `RATE_LIMIT_FAILURE`, `INVALID_PRE_KEY_FAILURE` [src]; the relay drops `recipientAddress` before answering |
| `/v1/sent/lookup` | `{connection_id, action_id}` | `{state: "sent", timestamp, results} | {state: "not_sent"} | {state: "unknown"}` | none (reads the send record) |
| `/v1/contacts` | `{connection_id}` | `[{aci, name}]` (contacts with an account id only; at most 2,000; no numbers) | `listContacts` (field names **(to be confirmed)**) |
| `/v1/groups` | `{connection_id}` | `[{group_id, name, member_count}]` (at most 500) | `listGroups` (field names **(to be confirmed)**) |
| `/v1/unlink-local` | `{connection_id}` | `{state: "removed"}` | `deleteLocalAccountData` [src] (never `unregister`, never `deleteAccount`); the phone must still unlink the device |
| `GET /v1/health` | none (signed, body empty) | `{relay_version, program_version, program_released_on, program_check_ok, instance_ok, accounts: [{connection_id, state: "ok" | "unlinked" | "unknown", last_event_at}], queue: {pending, oldest_at, dropped_total}}` for the signing company's connections only | `GET /api/v1/check`, `listAccounts`, `version` |
| `GET /healthz` | unsigned | `200 ok` or `503` (4.5), nothing else | `GET /api/v1/check` |

- `program_released_on` is the release date written into `signal-cli.version` with the version and checksum (section 14).
- The relay answers fixed codes, never signal-cli's own error text (it can echo numbers).

### 6.2 Incoming events

- The relay holds one stream `GET /api/v1/events` to signal-cli and keeps the last delivered event id on the volume for `Last-Event-ID`. signal-cli resends every kept event when it does not know the id (for example after it restarted) [src], so the relay drops events whose `event_id` it already queued (a seen-list on the volume, 7 days); the portal dedupes too (7.3). Reconnect with backoff (1 s to 30 s).
- **Normaliser** (`packages/signal-wire`, T-389): from each `receive` notification's `envelope` (`source`, `sourceNumber`, `sourceUuid`, `sourceName`, `sourceDevice`, `timestamp`; `dataMessage` with `timestamp`, `message`, `expiresInSeconds`, `viewOnce`, `mentions`, `attachments`, `contacts`, `groupInfo {groupId, groupName, revision, type}` [src], `remoteDelete {targetTimestamp, timestamp}` [src]; `editMessage {targetSentTimestamp, dataMessage}` [src]; `syncMessage.sentMessage` with `destination`, `destinationNumber`, `destinationUuid`, `timestamp`, `message`, `expiresInSeconds`, `viewOnce`, and its group info) it builds one of:

| Event `kind` | From | Carries |
|---|---|---|
| `message` | `dataMessage` from another person | `conversation` (`{kind:"direct", aci: sourceUuid}` or `{kind:"group", group_id, group_name?}` from `groupInfo`), `author_aci`, `author_name` (untrusted, cut at 80 characters), `sent_at` (ms), `text` (cut at 10,000 characters, then "(cut; open Signal)"), `expires_in_s`, `attachment_count`, `flags` (`view_once`, `sticker`, `unsupported`) |
| `sent_elsewhere` | `syncMessage.sentMessage` (the person wrote on the phone or Desktop) | as `message`, with the conversation from `destinationUuid` or the group, author = self |
| `edit` | `editMessage` | `conversation`, `author_aci`, `target_sent_at` (`targetSentTimestamp`), new `text` |
| `remote_delete` | `dataMessage.remoteDelete` | `conversation`, `author_aci`, `target_sent_at` (`targetTimestamp`) |
| `unlinked` | **made by the relay, not received** (below) | `connection_id` only |

  Dropped in the relay, never forwarded: receipts, typing, reactions (D-126), stories, calls, profile and contact updates, `sourceNumber`, `destinationNumber`, `sourceDevice`, mentions' targets, contact cards, attachment names, ids and files, group `revision` and `type`. A view-once message is forwarded with `text: null` and the flag; its text never leaves the relay's memory.
- **Unlinked device.** Removing the device on the phone does not arrive as a message. signal-cli marks the account unregistered after Signal's server answers "Authorization failed"; requests for that account then fail, and `listAccounts` stops listing it [src]. So the relay (T-390) checks `listAccounts` every 5 minutes and after any failed request for an account; an account of the map that is no longer listed, or answers as unregistered, is marked `unlinked` in health, its sends are refused (`unlinked`), and one `unlinked` event goes to the portal (T-391). The relay never re-registers or re-links by itself.
- **Queue on the volume** (`/data/relay/queue`): each normalised event is written (fsync) before its stream id is recorded, with an `event_id` (`<connection_id>:<author_aci or self>:<sent_at>:<kind>`).
- **Delivery:** batches of at most 50 events per company, `POST <PORTAL_ORIGIN>/api/webhooks/signal`, signed. `200 {accepted: [event_id...]}` deletes those events from the queue. `4xx` other than 429: the batch is dropped with a count (`dropped_total`) and a log line with codes only. `429`, `5xx`, timeout, network error: retried with backoff (5 s doubling to 10 min), for at most 72 hours per event; after that the event is dropped and counted. The portal being down for less than 72 hours loses nothing; longer loses the oldest messages (shown on the page as "N Signal messages could not be delivered to the portal", from `dropped_total`).
- If the relay's stream is down while signal-cli keeps running, signal-cli keeps only the last 1000 events in memory; more are lost. The relay supervises its own stream and the platform restarts the container (4.5); the daily health job (section 12) watches.

### 6.3 What the relay may call (allow-list)

`startLink`, `finishLink`, `send` (with `recipient` of exactly one account id, or `groupId`; `message` only), `listContacts`, `listGroups`, `listAccounts`, `version`, `deleteLocalAccountData`, and `GET /api/v1/check`, `GET /api/v1/events`. Every request to signal-cli carries `Host: 127.0.0.1:7583` and `Content-Type: application/json` (otherwise `421` or `415` [src]). Anything else is refused by the relay's client before it is sent; a test enumerates `register`, `verify`, `unregister`, `deleteAccount`, `updateProfile`, `setPin`, `sendReceipt`, `sendTyping`, `sendReaction`, `remoteDelete`, `block`, `joinGroup`, `quitGroup`, `updateGroup`, `updateContact`, `addDevice`, `removeDevice`, `submitRateLimitChallenge` and refuses each. `send` with attachments, mentions, quotes, `editTimestamp` or more than one recipient is refused.

### 6.4 Send once

The relay keeps a send record per `action_id` on the volume (14 days). A second `/v1/send` with the same `action_id` returns `already_sent` with the first answer and never calls signal-cli again. A send whose signal-cli call timed out is recorded `unknown`; `/v1/sent/lookup` answers `unknown` and the portal's reconciler ends the action `failed` / `outcome_unknown` at its give-up time (section 10.4). Never a blind resend. Rate limits in the relay: one send per 2 seconds and 60 per hour per connection; above that `refused / rate_limited`.

### 6.5 Logging

The hosting service keeps the container's logs and shows them in its dashboard to anyone with access to the account. So the rule "never text, never numbers, never secrets in logs" also protects against the service's log viewer.
- Never logged: message text, names, phone numbers, account ids (ACI), group ids, the link URI, secrets, signatures, variable values.
- Logged: connection id, company code, a hash of the event id, kind, counts, codes, durations, versions. Where a person must be told apart, a keyed hash: `peer#` + the first 8 hex characters of `HMAC-SHA256(log_key, aci)` (`log_key` random per bridge, created on first start in `/data/relay`).
- signal-cli is started with `--scrub-log` (its own scrubbing of numbers and ids in its log) and without `-v`; the relay passes signal-cli's output to the container log only after its own scrub (a line holding something shaped like a number, a UUID or a base64 id is replaced by `[scrubbed signal-cli line]`). Canary test in T-390.

## 7. Data (rule 6; D-123)

### 7.1 Keeping text: options and default

Because a message reaches the linked device once, a conversation can be shown again only if its text is kept somewhere.
- **(a) default:** kept in the company's own database, readable only by the connection's owner (RLS, not by any administrator), only when the company's policy allows it (`core.lane_policies.store_messenger_text = true`), for the days the policy sets (`messenger_text_retention_days`, 1 – 365, default 90), then deleted by a job.
- (b) kept only on the bridge (a second store holding text outside the database's rules, backups and RLS, at the hosting company; the page would call the bridge on every view). Not proposed.
- (c) not kept: the page shows "Signal messages are not kept for this company" and nothing else; reading and sending are off. This is what the code does while the policy flag is false.

Always, whatever the option: disappearing messages are deleted when the timer ends (`expires_at`; the page also hides a row whose `expires_at` has passed, before the job runs); view-once is never kept nor shown (a line "View-once message: open Signal on your phone"); "delete for everyone" deletes the kept text (the row stays as "This message was deleted"); an edit replaces the text (marked "Edited"); disconnecting deletes everything of the connection (7.4).

Supabase encrypts the database disk; the text column is not encrypted separately (an option, D-123 (a2): a per-connection key in the Vault, decrypted only inside an owner-checked function; about a day more).

### 7.2 `core.connections` (changes, T-393)

| Change | Notes |
|---|---|
| provider `signal` | added to the provider checks of `core.connections` and `core.webhook_events` (and `core.oauth_states` only if the check is shared) |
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
  - `comms.signal_ingest(p_lane, p_connection, p_events jsonb)`: service role only; refuses when the company's `store_messenger_text` is false (returns `not_kept`, nothing written), when the connection is not an active `signal` row of that lane, or when an event is malformed; idempotent per event; applies `edit`, `remote_delete`; creates conversations; an `unlinked` event sets the connection `reconnect_required`; returns accepted ids.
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
  bridge: { id: slug, url: httpsOrigin }, // the bridge service's id and its HTTPS address given by the hosting service; the secrets are in the Vault under the id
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
| Program too old (`program_released_on` older than 90 days) | band "The Signal bridge needs an update. Messages may stop arriving." Sending off. From 75 days: an amber line for owner and admin_technical on Settings only ("Update the Signal bridge within two weeks"). | owner; admins on Settings |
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

**Signal bridge card** (Settings → Connections, owner and admin_technical, when `signal.enabled`): the bridge id and address from settings; "Secrets created" yes or no and when; **Create secrets** / **Replace secrets** (fresh step-up): the two values shown once, each beside its variable name (`SIGNAL_LANE_<CODE>_TO_BRIDGE`, `SIGNAL_LANE_<CODE>_FROM_BRIDGE`) with a Copy button, plus the reminder that `SIGNAL_LANES` must list `<CODE>`; Remove; **Check now** (health) and the last health result (reachable, program version and age, instance ok, queue). No message data.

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
| `sent`, every result `SUCCESS` | `verified` (`result = {timestamp}`); `comms.signal_record_sent` writes the message (`via: portal`) before the text is purged |
| `sent`, a direct message whose one result is `UNREGISTERED_FAILURE`, `IDENTITY_FAILURE` or `INVALID_PRE_KEY_FAILURE` | `failed` / `recipient_failed`, "Signal did not deliver it to <title>. Check Signal on your phone." (an identity failure means the contact's safety number changed: the person confirms it on the phone) |
| `sent`, a direct message with `NETWORK_FAILURE` or `RATE_LIMIT_FAILURE` | `failed` / `not_delivered` or `rate_limited`, "Not sent. Try again in a minute." (nothing reached the recipient) |
| `sent`, a group with some `SUCCESS` and some failures | `failed` / `partial`, "Sent to some members of <title> only. Check Signal on your phone before sending again." Recorded as sent (the text reached the conversation). |
| `already_sent` | as the first answer (`already_applied`), recorded once (the unique key of 7.3) |
| `refused` (`rate_limited`, `unlinked`, `bad_recipient`, `too_long`) | `failed`, nothing sent; fixed text per code |
| timeout, network error, 5xx | no retry; `executing`; the `SignalReconciler` (registered with `action.reconcile_stuck`) asks `/v1/sent/lookup`: `sent` → as the rows above; `not_sent` → `failed` / `not_sent` (safe to send again); `unknown` or unreachable → stays, and at `reconcile_give_up_minutes` `failed` / `outcome_unknown`: "Outcome unknown: check Signal on your phone before sending again." |

A portal send's sync copy does not come back to the sending device (a linked device does not receive its own sent messages as sync; **(to be confirmed)**), so verification is signal-cli's answer and the relay's send record, not a read-back from Signal. Stated as a limit (section 17).

### 10.5 What the person sees

Plain-text composer; "Send" and the line "Send posts this exact text to Signal as you (logged)." On desktop Ctrl/Cmd+Enter sends and Enter is a newline; on the phone only the button sends. States: Sending… → Sent / Not sent (reason; the text stays in the composer) / Sent to some members only / Outcome unknown. The composer is replaced by one line when a gate is off ("Sending is not switched on for Signal in this company", "Unlock sending with your authenticator code", "The Signal bridge cannot be reached"). "New message": a searchable list of contacts and groups from the bridge (names as untrusted text, no numbers), then the same composer. No AI draft button.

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
| `signal.health` | daily at 07:00 America/New_York, and on "Check now" | per company with `signal.enabled`: `GET /v1/health`; writes `comms.signal_bridge_health`; sets each connection `active` / `reconnect_required` (unlinked) / `degraded` (unreachable); notifies owner and admin_technical of the company through the existing notification path with content-free text when: unreachable, a second instance refused (`instance_ok` false), program older than 75 days ("Update the Signal bridge: open the update pull request the lead prepares, or ask the lead") or 90 days ("too old"), a connection unlinked, `dropped_total` grew. No message content, no name, no number. |
| `signal.purge` | every 5 minutes | `comms.signal_purge` per company: disappearing past `expires_at`, retention past `purge_after`, everything when the policy no longer keeps text |
| `action.reconcile_stuck` | existing | `SignalReconciler` for `signal.message.send` |
| none | | no polling of the bridge for messages: the bridge pushes |

The inbound webhook is a route, not a job: it writes in the request (small batches) and answers the accepted ids; no Inngest event carries text.

## 13. Security notes

- Signal's end-to-end protection ends at the bridge for this device: the bridge decrypts Robert's messages, at a hosting company. This is the sentence of H-127 and the reason for Robert's own yes.
- The bridge service holds nothing else: no other code in the image, no other service on its volume. The hosting account signs in with GitHub (two-factor on); only Saurabh is a member.
- signal-cli is reachable on 127.0.0.1 only; the public address reaches only the relay, which refuses every unsigned request except `/healthz` (no details).
- The webhook trusts nothing but the signature: company from `X-Signal-Lane` must equal the connection's lane; events for a connection in another company, a disconnected connection or a company without kept text are dropped and counted (codes only).
- The connector's guard (every call): company brand, `signal.enabled`, feature, connection provider `signal` and owner = the session user for person requests, the bridge id and url from settings, the secrets from the Vault.
- Canary test: a canary text, name, number and ACI in fake events appear in no log line, audit row, error, Inngest event or response other than the owner's page data.
- Review depth: every task of this phase is app code (RLS, connectors and secrets, approvals) or the service holding the keys: full security and code review, fix all BLOCKER and HIGH. (Saurabh asked on Dec 8, 2026 to skip review passes for the work then remaining; this spec asks for them for Signal because of the keys and the messages; the lead decides with Saurabh and writes it in each PR.)

## 14. Operations (runbook `docs/runbooks/signal-bridge.md`, T-392)

Written as click-by-click steps for a person with no technical knowledge: which page, which button, what to type, what the page should show next. No command line anywhere.
- **Who:** Saurabh clicks; agents write the files, the runbook and the update pull requests, and never change the service.
- **First page: if something went wrong** (a broken-into hosting account, a leak, a lost phone): Robert unlinks on his phone; Remove the secrets in the portal; delete the service's volume; then the setup again.
- **Setup:** H-126 (account and service), then H-129 (variables, settings, link).
- **Update at least every three months** (signal-cli: "releases older than three months may not work correctly"): the lead prepares a pull request that changes `signal-cli.version` (version, SHA-256 from the release page, release date); Saurabh merges it; the service rebuilds and redeploys by itself; Settings → Signal bridge → Check now shows the new version. The daily job tells the administrator from 75 days on; the page says "too old" at 90.
- **What to check after any deploy:** the service's page shows the deployment as active; the portal's Check now says reachable.
- **Change a secret:** Settings → Signal bridge → Replace secrets → copy each value into the service's Variables page → save (the service redeploys) → Check now within 30 minutes.
- **Unlink:** first from Robert's phone (Linked devices → Unlink), then Disconnect in the portal.
- **Move the bridge** (another account or service): create the new service as in H-126, new secrets, Robert links again; then delete the old service and its volume. Never copy the volume.
- **Never:** raise the number of replicas; attach the volume to a second service; paste a secret anywhere but the Variables page; turn on a setting that exposes the service's private network.
- **Logs:** the service's log page shows codes and counts only (6.5); a line with a number or a name in it is a bug to report to the lead without copying the line.
- **Cost:** the service's billing page once a month; tell the lead if it is above the estimate of D-128.

## 15. Edge cases

- The same Signal account linked in a second company → refused (D-23 index); nothing stored; the relay's pending link is cancelled and its local data removed.
- A second account for the same person beyond the limit → refused with a fixed text.
- The QR code is scanned after it expired → `expired`; start again.
- A message arrives for a connection that was disconnected a minute ago → dropped (counted).
- The policy flag turns false → the next purge deletes every kept row of the company; the page shows "not kept"; the bridge still receives (the protocol expects it) and the webhook drops.
- A disappearing message with a timer of 5 seconds → stored with `expires_at`, hidden on the page after it, deleted by the next purge (at most 5 minutes later). Accepted; D-123's sub-question.
- An edit or a delete for a message the portal never kept → ignored.
- The same event delivered twice, or resent by signal-cli after a restart → one row (relay seen-list and the unique key).
- A group whose name changes → title updated on the next message with a `groupName`.
- A contact without an account id (number only) → not offered in "New message" ("Write to this contact in Signal on your phone").
- A message request from an unknown sender → shown as any message (Signal may hold it until accepted on the phone; **(not checked)** what a linked device receives).
- The portal is down for 3 days → the bridge queue holds up to 72 hours; older dropped with a count.
- The hosting service redeploys or restarts the container → a gap of about a minute; nothing lost that Signal's servers still hold (4.5).
- Two instances start at once (a misclick, a platform fault) → the second waits for the lock and then fails; the health job reports it.
- A variable is missing after a change → the new deployment ends at start with a log line naming the variable. Because a service with a volume never has two deployments at once **[rw]**, do not count on the old one still running: Check now shows "cannot be reached" until the variable is corrected and "Deploy" is pressed again (runbook, first page).
- The volume is deleted → the link is lost (4.5); Robert links again.
- Send pressed twice → one action, one bridge call.
- Send times out → reconciler and send record decide; never a resend.
- Two people in the same company each link their own Signal → each sees only their own.
- Robert removes the device on the phone → the relay notices within 5 minutes → `unlinked` → band and relink button.

## 16. Acceptance tests (Given / When / Then)

All synthetic: a fake signal-cli (JSON-RPC and Server-Sent Events, `services/signal-bridge/test/fake-signal-cli`, T-389) for the relay, and a fake bridge (MSW, `packages/connectors/src/signal/fake-bridge.ts`) for the portal. Numbers `+15550100` – `+15550199`, ACIs from a fixed synthetic list, names "Alpha Co", "Test Person".

1. **Signature.** Given a relay with company A's secrets from its variables, when a request is unsigned, signed with B's secret, older than 60 s, or repeats a nonce, then `401` and no signal-cli call.
2. **Per-company isolation.** Given connection X linked for company A, when company B signs a send for X, then `403 wrong_lane` and no signal-cli call.
3. **Variables.** Given `SIGNAL_LANES=PKG,NC` and no `SIGNAL_LANE_NC_FROM_BRIDGE`, then the relay stops at start with one line naming that variable and no value.
4. **Method allow-list.** When any method of 6.3's refused list is attempted through the relay's client, then it is refused before any request; every allowed request carries the local `Host` and the JSON content type.
5. **Link.** Given the fake answers `startLink` and then `finishLink` with a synthetic number and ACI, when the person links, then the page draws a QR code of the URI, the connection becomes `active` with the ACI and the last two digits, and no table, log or response holds the full number.
6. **Link in a second company.** Given that ACI linked in company A, when it is linked in company C, then refused, nothing stored.
7. **Inbound, kept.** Given `store_messenger_text` true, when the fake emits a direct message and a group message (`groupInfo`), then the relay delivers them, the portal stores two conversations and two messages, and the owner sees them.
8. **Inbound, not kept.** Given the flag false, when the same arrives, then nothing is stored and the page says "not kept".
9. **Resent events.** Given the fake restarts and resends every kept event for an unknown `Last-Event-ID`, then the portal receives each event once.
10. **Privacy.** Given Robert and Saurabh (owner and admin_technical of company A) each with a Signal connection, then each sees only their own conversations; Saurabh's direct database read of Robert's rows returns none; a member of company B reads nothing of A; Saurabh's Settings shows Robert's row as health only, without the ACI.
11. **View-once, attachment, sticker.** Then the rows have no text and the page shows the fixed lines; the relay's queue file holds no view-once text.
12. **Disappearing.** Given `expiresInSeconds` 60, then the page hides it after 60 s and the purge deletes it.
13. **Delete for everyone and edit.** Given `dataMessage.remoteDelete` and `editMessage`, then the kept text is gone ("This message was deleted") and the edit replaces the text ("Edited").
14. **Sync copy.** Given a `syncMessage.sentMessage`, then it is stored as the person's own message (`via: phone`).
15. **Unlinked.** Given the fake's `listAccounts` stops listing an account, then within one check the relay's health says `unlinked`, one `unlinked` event reaches the portal, the connection is `reconnect_required` and sends are refused.
16. **Portal down.** Given the webhook answers 503 for 10 minutes, then the relay retries and delivers everything once afterwards; given 73 hours, then the oldest events are dropped and the page shows the count.
17. **One instance.** Given a fresh lock of another instance id on the volume, then the relay does not start signal-cli, waits, and exits with `second_instance` after 5 minutes; given a stale lock, then it starts.
18. **Send = approval.** Given `send` on, policy `signal_send`, `approvals_live`, a fresh step-up, when the person presses Send, then exactly one bridge `send`, the action `verified`, history proposed → approved → executing → verified by that person, `payload.text` empty, and the message in the conversation (`via: portal`).
19. **Send results.** Each `type` of 10.4 for a direct message, and a group with mixed results, gives the state and text of the table.
20. **Double click.** Two requests with the same `clientRequestId` → one action, one bridge call.
21. **Unknown outcome.** Given the bridge times out after sending, when the reconciler runs, then `/v1/sent/lookup` says `sent` and the action is `verified` without a second send; given `unknown` until give-up, then `failed` / `outcome_unknown`.
22. **Gates.** With `approvals_live` false, without `signal_send`, without `store_messenger_text`, without the feature, with a stale step-up, with the bridge unreachable or too old: refused before any bridge call; the composer names the gate.
23. **Another member.** Another member of the same company cannot propose, approve or see a Signal action of Robert's connection (pgTAP and route).
24. **No bulk.** A send with two recipients or with an attachment is refused by the schema, the route and the relay.
25. **Untrusted text.** Given a message with HTML, a `javascript:` URL, bidi characters and 50,000 characters, then it is drawn as inert text, cut at 10,000, and no link is made.
26. **No AI.** No assistant tool and no context builder reads `comms.signal_*` (static test).
27. **Health.** Given the fake reports a program released 80 and then 95 days ago, when `signal.health` runs, then the admins get the 75-day notice, then the page shows "too old" and sending is off; no notice holds content.
28. **Show-once secrets.** Given Create secrets, then the two values are in the response once and in the Vault; a reload of Settings shows only "Secrets created"; no log, audit row or later response holds them.
29. **Disconnect.** Then the conversations and messages of the connection are deleted, open actions invalidated with text purged, and the page tells the person to unlink on the phone.
30. **Canary.** A canary text, name, number, ACI and secret appear in no log line (relay and portal), audit row, error or event.
31. **Group page.** Given two companies with linked Signal, then `/group/texts` lists both companies' conversations with the company names, and a click opens the company page.
32. **Phone.** Render tests at 375 px: list, open conversation with back, sticky composer, QR page.

## 17. Risks and what is not known

- **Unsupported by Signal.** signal-cli is unofficial; Signal promises nothing; a protocol change can stop it until signal-cli is updated; an old version stops working (three months). **Not checked:** whether Signal has ever blocked this program or an account using it.
- **Not checked:** how long an idle linked device stays linked; how long Signal's servers hold messages for a device that is offline during a redeploy; what a linked device receives for message requests; whether signal-cli keeps any message history in its data directory (the builder of T-392 looks and the runbook says; if it does, the relay cleans it).
- **A third supplier:** the hosting company can technically reach the volume with the keys (D-122, D-128); whether it encrypts volumes at rest is not checked.
- **Cost:** Railway's prices are from its own pricing page **[rw]**; how much this bridge uses (the lead's estimate: 5 to 15 US dollars a month) is confirmed by the first bill.
- The bridge decrypts Robert's messages: whoever controls the hosting account can read and send as him until unlinked (section 5).
- Messages arriving while the relay's stream is down beyond signal-cli's 1000-event memory are lost; while the portal is down beyond 72 hours, dropped.
- Verification of a send is signal-cli's answer, not a read-back from Signal.
- Delivery receipts may be sent by signal-cli by itself (to be confirmed); read receipts never.
- Legal: Signal's Terms say nothing of other clients; this use is personal, by the account holder, approved message by message.

## 18. Open decisions (in `docs/backlog.md`)

- **D-122** keys on the bridge's volume at the hosting company (rule 4 conflict). Default: yes, as section 5.
- **D-123** keeping the text: (a) in the company's database, owner-only, policy flag, 90 days (default); (b) bridge only; (c) not kept. Sub-questions: retention days; text of disappearing messages with very short timers.
- **D-124** which company the connection belongs to. Default Pub K Group; options Nichols Capital, the Personal lane `P` (not set up today).
- **D-125** how fresh the authenticator code must be for a Signal send. Default: 8 hours for the chosen company, as Teams and Monday; the code default stays 5 minutes.
- **D-126** first-version scope: groups in (default yes); reactions not shown (default); reply from the group page (default no).
- **D-127** the ready-made REST wrapper (asked by Saurabh). The lead's default: not used (4.1).
- **D-128** where the bridge runs: (a) Railway (default), (b) Render, (c) a virtual machine (not written up unless chosen).

## 19. Human items (in `docs/backlog.md`, "Needs human")

H-126 (create the hosting account and the bridge service, click by click), H-127 (Robert's own yes and Saurabh's answers to D-122 and D-123), H-128 (the database parts before each merge), H-129 (the variables, the settings files, Robert links, the hand check, click by click).

## 20. Tasks

Phase B21 in `docs/backlog.md`, in build order: T-389 (wire contract and fake signal-cli; done) → T-390 (relay: signed requests with secrets from variables, link, send, contacts, health, unlinked detection, supervisor, lock) → T-391 (relay: incoming events, queue, delivery) → T-392 (the one Dockerfile, the platform settings, the runbook) → T-393 (settings, policy, tables, RLS, pgTAP) → T-394 (connector, fake bridge, Settings: show-once bridge secrets, link, disconnect) → T-395 (webhook, ingest, purge and health jobs) → T-396 (the page, company and group, read side) → T-397 (sending: SQL, writer, reconciler, approvals module) → T-398 (sending: route and composer) → T-399 (go-live hand-over: operator files and runbook; needs H-126, H-127). Every build task runs with the fakes and needs no human item.
