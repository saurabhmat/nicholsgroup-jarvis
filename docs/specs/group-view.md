# Spec — Group view ("Nichols Group": the companies a person can open, shown together)

Status: proposed (planner output for T-305, Nov 29, 2026). Owner: Saurabh. Users: Robert (owner of every company he opens); anyone else who can open two or more companies.
Read `CLAUDE.md` (rules 1, 2, 3, 5, 7, 9, 13), `docs/architecture.md` §5.2, §5.4, M4, M9, and `docs/plan-review.md` ("All companies (owner)", Nov 4, 2026) first.
Backlog: Phase B14, T-305 (placeholder), implemented by T-306 – T-317. Human items: H-090, D-72, D-73.
Added Nov 29, 2026 after Saurabh's answers to D-72 ("D72 - total") and D-73 ("yes when we select Nichola Group...summary needs to be combined....just like everything else"): the money sum is specified in §9.7.1 (T-317, D-79); the combined summary has its own spec, `docs/specs/group-summary.md` (T-318 – T-324, D-74 – D-78, H-091).

## 1. Purpose

Saurabh, Nov 29, 2026 (verbatim, from the backlog phase note): "Now we need to add one more option on the top, which is Nichols Group. What it does is, if we select Nichols Group, then both the Nichols Capital and Pubkey details will be clubbed and shown in a similar kind of dashboard, in a similar kind of interface that we have for individual ones for Nichols Group. It's going to combine both of the details and show it as a whole."

The group view is a **way of looking** at the companies a person can already open, on one page, each row saying which company it belongs to. It is never a permission, never a lane, and never a place where data of two companies is combined into one figure or one model call.

This reopens the Nov 4, 2026 decision in `docs/plan-review.md` ("'All companies (owner)' comes after the pilot. A combined view across lanes needs its own design (every query is per lane) and its own decision"). This spec is that design; the decision is Saurabh's request plus the defaults in §4.

## 2. Scope and out of scope

**Version 1 (T-306 – T-311):**
- A setting that names the group and switches the option on (§6.2).
- A first entry in the company list (side menu and iPhone header), above the companies, shown only to a person who can open two or more group companies (§10).
- A bookmarkable route `/group` that re-checks access on every request (§6).
- Group Home: approvals waiting by company, "Needs your attention" across companies, Today and the next 7 days across companies, each company's own AI summary under its name, money by company (side by side, no group total) (§9).

**Later versions, in this order (T-312 – T-315):** Calendar, Inbox, Finance, Messages (§11). Contacts is a placeholder page in every company today, so its group page is the same placeholder and ships with the shell (T-307).

**Optional, after version 1:** inline Reply on group Home rows (T-316); a "sum of the companies shown" money row only if Robert says yes (D-72, T-317).

**Added Nov 29, 2026 (answers to D-72 and D-73):** the "Sum of the companies shown" row is approved (T-317, §9.7.1). One combined summary replaces the per-company summary cards (`docs/specs/group-summary.md`, T-318 – T-319; a model-written part T-320 – T-324 waits on D-74).

**Stays per company (the group view links into the company):** Settings, Approvals, onboarding / AI brain, the assistant ("Ask Jarvis"), Tasks (Projects), Claude, ChatGPT, GovCon news, connection health, reconnect and "sync now".

**Never (this version):** a model call that receives content of two companies (§9.6, D-73); a SQL function, view, cache entry, job, memory item or table row that takes "group" or several lanes; a group total of money (D-72); Nichols Law (`NL`) in the group (rule 13).

> **Changed Nov 29, 2026.** Saurabh answered D-73: "yes when we select Nichola Group...summary needs to be combined....just like everything else". The first item above is reversed for the optional Part B of `docs/specs/group-summary.md` only (a model sees the companies' own saved summaries, never their mail or calendar; waits on D-74). The default Part A combines the summaries by rules, with no model call. Part B's per-company storage stores a lane list as data (`group-summary.md` §6.4, D-75); "takes several lanes" is read there as "reads several lanes' data". Saurabh answered D-72: "D72 - total". The third item is reversed by §9.7.1: a "Sum of the companies shown" row computed in the app from each company's SQL figures, never stored. It is still not a group total in the accounting sense (no consolidation, no intercompany eliminations).

## 3. Rules applied

- **Rule 1.** Every read is one read per lane through the lane router (`guards().requireLane(laneId)` → `getLaneClient`), with that lane's id, through the loader the company page already uses. Results are merged in the app, in pure functions that receive already-read per-lane results and make no database call (§8).
- **Rule 2.** The group's name and its on/off switch are a deployment setting, not code (§6.2). Nichols Law is kept out by its data plane, never by its code (§6.3).
- **Rule 3.** No new table, column, SQL function or migration. Nothing needs `lane_id`, RLS or pgTAP because nothing is stored. If a later task finds it needs storage, it stops and the spec is revised first.
- **Rule 5.** The group view writes nothing. Every action is a link into the row's own company page, where the existing approval path runs (§9.4, §13). *(Nov 30, 2026, T-316: one exception, built and reviewed: an attention row on group Home may carry company Home's own Reply control, acting in the row's own company. It only creates a reply PROPOSAL through that company's existing route, after the person's own click and submit; the approval step is unchanged. See §13.4.)*
- **Rule 7.** Figures come from each company's existing SQL (`core.home_finance`, `core.home_finance_detail`, …). The group view shows them side by side and never adds them (§9.7). Book balances are labelled "book balance". *(Nov 29, 2026, D-72 "D72 - total": one exception, the "Sum of the companies shown" row of §9.7.1, an exact decimal sum of the SQL figures shown above it, made only when the figures can be added honestly.)*
- **Rule 9.** Subjects, names, titles and summaries are untrusted text: rendered as text, never used to decide access or trigger anything. The cross-company "same invitation" match only decides whether one row or two are drawn (§9.5).
- **Rule 13.** `NL` is never in the group (§6.3).

## 4. Decisions

### 4.1 Decisions given by the lead (default, Saurabh was told, Nov 29, 2026)

| # | Decision | Reason |
|---|---|---|
| G-1 | **No new access.** The group shows only companies the person can already open, and inside each only what their role and views allow there. A person with one company never sees the option. | RLS and the lane router stay the only gates. The group adds a page, not a right. |
| G-2 | **Rule 1 stays.** One read per lane through the lane router with that lane's id; merged in the app. Nothing SQL-side, cached, scheduled, AI or remembered takes "group" or several lanes. No row without `lane_id`. | The isolation tests that exist for every lane keep covering the group view unchanged. |
| G-3 | **`NL` is never part of it**, whatever a person's memberships. | Rule 13; the NL data plane is separate (architecture §5.2). **Changed Dec 6, 2026 (D-117, T-376): what the group excludes is a lane on the `nl` data plane (P-2), and that is all it ever checked. Nichols Law was moved to the `core` plane on Saurabh's word, so it is part of the group like any other company the person can open (or as `GROUP_VIEW_LANES` lists). Every "`NL` never" line of this spec now reads "a lane on the `nl` plane never"; the tests that prove it use the seed, where `NL` stays on `nl`.** |
| G-4 | **The name is a setting, not code.** | Rule 2. Decided in §6.2: a server environment variable `GROUP_VIEW_NAME`. |
| G-5 | **Which companies:** every enabled company the person can open except `NL`. | Simplest correct default. A configured list is added now as an optional setting (§6.2, P-3), unset by default. |
| G-6 | **Every row says which company it belongs to**, and every action runs in that row's own company with its rules, and says so. Approvals stay per company. | The person must always know which mailbox, calendar or company an item and an action belong to. |
| G-7 | **AI:** no model call receives content of two companies in this version. Group Home shows each company's own existing summary under its name and never triggers an AI run. Mixing is Robert's decision (D-73). | Each lane's policy (`llm_allowed_categories`) decides what the model may see for that lane; architecture M4: "per-lane sub-calls; a composer step sees only the summaries the lane policies allow". **Reversed Nov 29, 2026** by Saurabh's answer to D-73 ("yes when we select Nichola Group...summary needs to be combined....just like everything else"): one combined summary, `docs/specs/group-summary.md`. Its default Part A still makes no model call; the model-written Part B (only the companies' saved summaries, only where `cross_lane_summary_allowed = 'summary'`) waits on D-74. |
| G-8 | **Money:** computed in SQL per company; shown side by side per company. Resolved in §9.7: **no group total in version 1**; whether to add one is D-72. | Rule 7; see §9.7 for why a sum is not safe yet. **Answered Nov 29, 2026** (Saurabh: "D72 - total"): taken as option (b), a "Sum of the companies shown" row with the conditions of §9.7.1 (T-317). |
| G-9 | **Order of delivery:** v1 = switcher entry + group Home; then Calendar, Inbox, Finance, Messages (order chosen in §11); Contacts placeholder with the shell. Settings, Approvals, onboarding and the assistant stay per company. | Cheapest and safest first (§11). |
| G-10 | **URL:** a reserved segment that can never be a lane code; bookmarkable; access re-checked on every request. Decided: `/group` (§6.1). | Lane codes are `^[A-Z]{1,8}$` in the database and the router; a lowercase word cannot be one. |

### 4.2 Decisions taken by the planner (beyond G-1 – G-10)

| # | Decision | Reason |
|---|---|---|
| P-1 | **Unset name = option off.** With no `GROUP_VIEW_NAME`, nobody sees the entry and `/group` redirects to `/`. | One switch, no code change to turn it on or off; production stays as it is until Saurabh sets the value (H-090). |
| P-2 | **`NL` is excluded by data plane, not by code.** The group takes only lanes on the `core` data plane. | Rule 2 forbids a company code in app code. The database already forces `NL` onto the `nl` plane (`check (code <> 'NL' or data_plane = 'nl')`, migration `20261031041722_lanes_and_lane_policies.sql:45`), and the router already lists only `core`-plane lanes (`packages/core/src/lane-router/index.ts:138`) and refuses an `nl` client (`:111`). The group checks the plane again itself (§6.3), so a later change to `listLanes` cannot pull `NL` in. |
| P-3 | **Optional company list `GROUP_VIEW_LANES`** (comma list, same format as `ENABLED_LANES`). Unset = G-5 default. | The Personal lane `P` is on the `core` plane (architecture §5.1). Once it is enabled, the G-5 default would put Robert's personal mail into "Nichols Group". The list costs a few lines now; see §5, item 2. |
| P-4 | **Version 1 rows have Open, not Reply.** Each attention row opens the message in its company (`/<lane>/inbox/<messageId>`), where Reply already works. Inline Reply on group Home is T-316, after the version-1 security review. *(Built Nov 30, 2026: see §13.4.)* | Reply creates an approval proposal (rule 5). Reaching it through the company page uses the existing, reviewed path unchanged. |
| P-5 | **Group Home never mounts `BriefingAuto`** (the client component that asks for a summary run on mount, `apps/web/components/briefing-auto.tsx:3`) and calls no briefing action. | G-7: the group view never triggers an AI run, not even a per-company one. *(Nov 29, 2026: still true for every per-company run and for the combined summary's Part A. Only the optional Part B of `docs/specs/group-summary.md` (D-74) adds one pinned action file under `/group` that starts a combined run, §6.7 there.)* |
| P-6 | **The same meeting seen in two companies is drawn once, with both company chips**, matched by the existing "same invitation" rule (same title and times, not two different meeting links). Two different mailboxes' copies of one mail thread are drawn **twice**, once per company. | Within a company, today's events are already de-duplicated this way (`analyzeDay`, `packages/modules/briefing/src/domain/calendar.ts:121`), so the group behaves the same. A mail thread in two mailboxes is two messages with two reply paths, as in D-70 (Teams). |
| P-7 | **No sums of counts either.** "Next 7 days" shows meetings per company ("Nichols Capital 5 · Pub K Group 7"), not a total. | A total would double-count a meeting in both calendars. One rule everywhere: the group view never adds numbers across companies. *(Nov 29, 2026: counts stay unsummed. The one exception is the money row of §9.7.1, approved by D-72.)* |
| P-8 | **No persisted client state keyed by the group.** Group Home keeps no sessionStorage or localStorage entry (company Home keys its section state by lane and user, `apps/web/components/home-scope.tsx:3`). | The rule "no group id in any key" stays literal and testable. |
| P-9 | **Landing unchanged.** `/` still goes to the first company (`apps/web/app/page.tsx:25-32`). | Open question Q-S1. |
| P-10 | **GovCon news, Tasks (Projects), the KPI strip's feed tiles, the setup banner and the job-failure banner are not on group Home.** | Each is a company-level item. The news card and Tasks are lane settings; the banners lead to company Settings. The company switcher reaches them. |

## 5. Problems with the given decisions

1. **G-3 as written ("NL never"), implemented literally, breaks rule 2.** Writing `laneId !== "NL"` in app code is company-specific code. The group gets the same result from the data plane instead (P-2). No change to the decision itself.
2. **G-5 is unsafe once the Personal lane `P` (or `DE`) is enabled.** Both are `core`-plane lanes (architecture §5.1). With the default, Robert's personal mail and calendar would appear under the name "Nichols Group". This adds no access he does not already have, but it mixes personal and company items under a company name. The default is safe today: only `NC` and `PKG` are enabled. The fix is P-3 (`GROUP_VIEW_LANES`). **Before `P` or `DE` is enabled, Saurabh sets `GROUP_VIEW_LANES`.** This is written into H-090 step 5.
3. **G-1 is wider than architecture §5.4**, which lists "consolidated views" under the owner role only. G-1 lets anyone with two or more companies use the group view. This is safe because the group adds no access (every read is the company read, under that person's RLS). But it differs from the sponsor-facing architecture, so it is open question Q-R1 for Robert. Default: G-1.
4. **G-10 cannot work without one change to shared code.** The proxy treats any first path segment that is not on a short list as a lane and answers 404 when the lane check refuses it. `laneSegment` returns `"group"` as a lane (`packages/core/src/auth/index.ts:211-232`), and `laneVerdict` then answers `denied` (`:239-245`). So every document load of `/group` would be a 404 (`apps/web/proxy.ts:51-73`). T-306 adds `"group"` to `NON_LANE_SEGMENTS` (`packages/core/src/auth/index.ts:211`), with a test. The page's own check (§6.4) is the gate, as it already is for lanes.

None of the given decisions is impossible.

## 6. Route, setting and access check

### 6.1 Route `/group`

- Pages: `apps/web/app/group/layout.tsx`, `apps/web/app/group/page.tsx` (Home), `apps/web/app/group/more/page.tsx` (iPhone More), `apps/web/app/group/contacts/page.tsx` (placeholder); later `apps/web/app/group/{calendar,inbox,finance,messages}/page.tsx`.
- **Why no lane can ever collide.** A lane code must match `^[A-Z]{1,8}$` in three places: the `core.lanes.code` check (`supabase/core/supabase/migrations/20261031041722_lanes_and_lane_policies.sql:41`), the router's `LANE_ID` (`packages/core/src/lane-router/index.ts:58`) and `ENABLED_LANES` (`packages/core/src/env/schema.ts:90`: upper case). `group` is lowercase, so it can never be a lane code and **no database check is needed**. Next.js matches a static segment (`app/group`) before the dynamic `app/[laneId]`. URLs are case-sensitive, so `/GROUP` stays a lane-shaped URL handled by `[laneId]`, which answers 404 for a lane that does not exist. A test asserts that `LANE_ID.test("group") === false`, so the reasoning breaks loudly if the lane format ever changes.
- **Proxy:** `"group"` joins `NON_LANE_SEGMENTS` (§5, item 4). The proxy still refreshes the session and redirects signed-out users to `/sign-in` and AAL1 users to `/mfa` (`apps/web/proxy.ts:46`). It does no lane check for `/group`.
- **Bookmarkable:** every group page is server-rendered per request (`connection()`), from the URL and the session only.

### 6.2 The setting

Two optional server-only environment variables, added to the server schema next to `ENABLED_LANES` (`packages/core/src/env/schema.ts`) and to `.env.example`. The env test requires every server name to be in `.env.example` (`packages/core/src/env/env.test.ts:659`).

| Variable | Format | Unset |
|---|---|---|
| `GROUP_VIEW_NAME` | Trimmed text, 1 – 40 characters, letters, digits, spaces and `& . , ' -` only (no control or bidi characters). Example for Nichols production: `Nichols Group`. | The group option is **off** (P-1). |
| `GROUP_VIEW_LANES` | The `ENABLED_LANES` list format (upper-case lane codes, comma-separated). | Every group-eligible lane the person can open (G-5). |

Why an environment variable and not a table or `lane_config`:
- A table without `lane_id` is not allowed (G-2, rule 3).
- `lane_config` is per company, so two companies could disagree on the group's name.
- The name belongs to the deployment, as `ENABLED_LANES` does. A test deployment (H-040) can use a different name or none.
- `BRAND` (`apps/web/lib/brand.ts:3`) is a code constant with no company name (D-22) and stays as it is.

Setting the value in production is a human step (rule 12): **H-090**.

### 6.3 Which companies: `groupLanes`

A pure function in `apps/web/lib/group-lanes.ts`:

```
groupLanes(listed: LaneSummary[], setting: { name: string | null; lanes: string[] | null }): { name: string; members: LaneSummary[] } | null
```

- `listed` is exactly what `guards().listLanes()` returned for this request. That is the lanes the person is a member of at AAL2, enabled in the registry, served by this deployment and on the `core` plane (`packages/core/src/lane-router/index.ts:123-140`).
- `LaneSummary` gains `dataPlane: "core" | "nl"`, filled by `listLanes` from the `data_plane` column it already selects (`:132`). `groupLanes` keeps only `dataPlane === "core"` (P-2).
- When `setting.lanes` is set, only those codes are kept. A listed code that is not in the setting is left out. A code in the setting that the person cannot open is ignored: the setting can narrow the group, never widen it.
- Order: the order of `listed` (by code: `NC`, `PKG`). This order is the tie-break everywhere below.
- Returns `null` when the name is unset or fewer than two members remain.

### 6.4 The access check: `loadGroup`

`apps/web/lib/group-page.ts`, memoised per request with React `cache()` like `loadLane` (`apps/web/lib/lane-page.ts:16`). It takes no argument: the group comes from the session, never from the URL.

1. `await connection()`; `g = await guards()`.
2. `listed = await g.listLanes()`. This requires a session at AAL2 (`packages/core/src/auth/index.ts:173-182`). `AuthError` no_session → `redirect("/sign-in")`; mfa_required → `redirect("/mfa")`; forbidden → `redirect("/")`. Any other error is thrown (an error page, never access).
3. `group = groupLanes(listed, setting)`. `null` → `redirect("/")`. Showing the landing page reveals nothing the person does not already know.
4. Returns `{ name, members, lanes: listed, userId }`. `lanes` feeds the switcher.

The group layout and **every** group page call `loadGroup()` (a layout is not re-rendered on client navigation, as the lane-page comment says). Each per-company section then opens its company through `g.requireLane(laneId)` inside the existing loader. So every company is checked twice per request: once in the list and once in its own lane check.

The company layout (`apps/web/app/[laneId]/layout.tsx:26`) computes the group entry for its switcher from `lane.lanes` (already loaded) and the setting, with `groupLanes`. This adds no read.

## 7. Data model

None. No table, column, view, SQL function, migration, pgTAP file, Vault item, Storage object, Inngest function or lane_config key is added. The only type change is `LaneSummary.dataPlane` (§6.3).

Connector calls: none in version 1. Every version-1 read is SQL over synced indexes through the existing loaders. Group Messages (T-315) reuses the existing per-lane Teams reads (§11.4).

AI tools: none. Jobs: none.

## 8. Where the merge happens

```
apps/web/app/group/page.tsx                 server component: loadGroup(), then sections
  └─ apps/web/lib/group-home.ts             fan-out: for each member lane, IN PARALLEL, the existing per-lane loaders
        perLane(laneId) → LaneResult<T>     (each one calls g.requireLane(laneId) itself, as on company Home)
  └─ apps/web/lib/group-merge.ts            PURE functions: (LaneResult<T>[]) → merged view. No I/O, no clock, no DB.
  └─ apps/web/components/group-home-*.tsx   rendering; every row carries { laneId, laneName }
```

- `LaneResult<T> = { laneId; laneName; state: "ok"; value: T } | { laneId; laneName; state: "unavailable" } | { laneId; laneName; state: "no_access" } | { laneId; laneName; state: "hidden" }`.
  - `hidden`: the company's own module list hides that part (`laneGate(laneId).visible(module)`, `apps/web/lib/lane-modules.ts:55`).
  - `no_access`: the role or view gives nothing, or the lane check refused.
  - `unavailable`: an outage.
- A per-lane failure is caught **inside that lane's branch** (`Promise.allSettled` over lanes). One company failing never hides another.
- **Structural rule, tested (§13.3):** `group-home.ts`, `group-merge.ts` and the group components make no `.rpc(`, `.from(` or `.schema(` call and import no lane router. They call only the existing per-lane loaders listed in §9, each with one member's `laneId`.
- No React `cache()` is created with a group key. The existing memoised reads stay keyed by (lane client, lane code) (`apps/web/lib/lane-reads.ts:16,19`; the guards memoise one client per lane, `apps/web/lib/guards.ts:52-62`).

## 9. Group Home (version 1)

One instant `now` is taken per render after `loadGroup()`, and every lane's loader receives the same `now` and the same zone, `America/New_York`. Company Home always uses Eastern (`HOME_TZ`, `apps/web/components/home-page.tsx:53`), so both companies share one day window.

### 9.1 Layout (desktop, md and up)

*Removed from group Home on Dec 2, 2026 (T-345, D-102 (a)); group Finance unchanged.*

1. Header: eyebrow `{date} · {group name}`, greeting with first name, auto-refresh (`HomeAutoRefresh`, reused: `router.refresh()` every 5 minutes, which re-runs every check). There is no "Ask Jarvis" button (the assistant stays per company).
2. Approvals waiting, one line per company that has any (§9.3).
3. Two columns 2:1. Left: "Needs your attention" (§9.4). Right: "Today" and "Next 7 days" (§9.5).
4. "Summaries", one card per company (§9.6).
5. "Money by company" (§9.7).

### 9.2 Company chip

A small text chip with the company name from the lane record (`LaneSummary.name`), never from config or row content. Colour is not the only cue: the chip always has the name as text. It sits on every row of every merged list, before the existing account label (`sourceLabel`, `packages/modules/briefing/src/domain/source-labels.ts:29`). In a list where every row is from one company (only one company has mail, for example) the chip is still shown.

### 9.3 Approvals waiting by company

- For each member with `laneGate(laneId).visible("approvals")`: `waitingCount(g, laneId)` (`apps/web/lib/approvals.ts:418`), the same read `ApprovalsWaiting` uses (`apps/web/components/approvals-waiting.tsx:10-13`).
- Line: "{Company}: 2 approvals waiting", with a Review link to `/{lane}/approvals`. Hidden at 0. A failure in one company draws nothing for that company, exactly as company Home does.
- No approve, edit or reject on the group page (G-6, G-9).

### 9.4 Needs your attention (merged)

**Reads, per member lane, in parallel.** These are the same reads as company Home (`HomeSections`, `apps/web/components/home-page.tsx:157-160`):
- `briefingFor(client, laneId, now, "America/New_York")` (`apps/web/lib/briefing.ts:177`). Mail, calendar and Coverage for **the caller's own** accounts in that lane (D-43).
- `latestBriefing(client, laneId)` (`:312`). That lane's saved summary.
- `withSummaryApplied(brief.mail, saved)` (`:169`). That lane's own summary removes that lane's "no reply needed" items. It can only remove, never add.
- Only when `laneGate(laneId).visible("comms")`. Otherwise that lane is `hidden` for this section.

**Merge rule (`mergeAttention`, pure):**
1. Candidates per lane: `mail.fresh ?? mail.attention` (the full fresh, rule-ranked list of that lane, after step 3 above). Each lane's own `lane_config.briefing` decides what qualifies and its own `fresh_hours` decides what is fresh.
2. Each candidate gets `band = attentionBand(item)`. This is a new exported pure function in `packages/modules/briefing/src/domain/attention.ts` that gives the same band `rankAttention` uses internally (`BAND`, `:242`; today private). Mapping: priority → 0; waiting or unread with a money or deadline flag → 1; waiting → 2; unread → 3; security → 4; repeated failures → 5. A test proves that, for any input, sorting `rankAttention(...).fresh` by `attentionBand` then newest gives back the same order.
3. Sort all candidates by band ascending, then the latest inbound message newest first (`thread.receivedAt`), then group order of the lane, then the lane's own rank. The sort is stable and deterministic.
4. Show the first **5** (the same cap as company Home). The note reads "Top 5 across {n} companies". It adds "from the last 48 hours" only when every lane's `fresh_hours` is equal; otherwise it reads "from each company's attention window".
5. Below the list:
   - per lane with unshown fresh items: "3 more in {Company}" → `/{lane}/inbox` (→ `/group/inbox` once T-313 ships);
   - per lane with "still waiting" items: "{n} older waiting in {Company}" → `/{lane}/inbox?view=waiting`.
6. React keys and test ids use `${laneId}:${item.key}`, because `item.key` is unique only within a lane.

**Duplicates.** One mailbox can be connected in one lane only: a unique index on `(provider, lower(external_account_id))` for live connections (`supabase/core/supabase/migrations/20261104110000_connections_account_index_v2.sql:15-17`). So one message never comes back from two lanes. One conversation received by two different mailboxes (Robert's nichols.capital and pub-k.org addresses, for example) is two messages, drawn as two rows, each with its company chip and mailbox label (P-6).

**Each row** shows the same fields as company Home (sender, subject with figures masked, reason, flags, the lane's own summary note for that message from `notesByMessage(saved)` of **that** lane), plus the company chip.

**Actions on each row:**
- Open: `/{lane}/inbox/{messageId}`. Its accessible name is "Open in {Company}" (`aria-label`); the visible label stays "Open".
- "Open in Gmail" or "Open in Outlook" where the company row has it.
- No Reply in version 1 (P-4). *(T-316, Nov 30, 2026: a row has Reply exactly where that company's own Home shows it to the same person: owner or admin_technical, the company's policy allows an email write, and for a Microsoft mailbox the write grant. The rows are drawn first without Reply and get it when each company's answer has arrived. A person who cannot reply in a company sees Open only on its rows, and nothing that says why. The drawer's title is "Reply from {mailbox} in {Company}".)*

**Rendering.** The row markup is taken out of `AttentionSection` (`apps/web/components/home-briefing.tsx:252`) into a component that takes its own `laneId`. Company Home renders it unchanged, and a test proves company Home's output is the same before and after.

### 9.5 Today and next 7 days

**Reads:** the `calendar` part of the same `briefingFor` result per lane (no extra read), only when `laneGate(laneId).visible("calendar")`.

**Today (`mergeToday`, pure):**
- All of each lane's `today` events (already without declined events and de-duplicated within the lane by `analyzeDay`).
- Across lanes, two events that are the same invitation are drawn as **one** row with both company chips (P-6). The rule is the existing `sameInvitation` (`packages/modules/briefing/src/domain/calendar.ts:111`, today private; T-309 exports it unchanged). The row's links (calendar page, meeting link) are those of the first company in group order; the second chip links to `/{otherLane}/calendar?view=day&date=…`.
- Sort: all-day events first, then by start time, then end time, then group order.
- **Cross-company overlap:** a timed event that overlaps a timed event of another company (not the same invitation) gets the flag "Overlaps a {Company} meeting". The overlap test is the one `analyzeDay` uses. Clashes within a company keep their existing flag.
- Times are shown in America/New_York (company Home's zone).

**Next 7 days (`mergeAhead`, pure):**
- Each lane's `ahead` (its notable events, up to 8 per lane, `apps/web/lib/briefing.ts:151`), merged with the same rule, sorted by start, the first **8** shown.
- The header line gives meetings per company from each lane's `aheadSummary`: "Nichols Capital 5 meetings · Pub K Group 7 meetings" (P-7: no total). "+{n} more in {Company}" links to that company's Calendar (→ `/group/calendar` after T-312).

**Window:** each lane's own `eventsWindow` (`apps/web/lib/briefing.ts:81`) over the same `now` and zone, so the windows are identical.

### 9.6 Each company's summary

- For each member: that lane's `latestBriefing` (already read in §9.4), shown read-only with the existing `AiBriefing` (`apps/web/components/home-ai-briefing.tsx:46`). The card is titled "{Company} summary". `controls` is `null` (no "Regenerate", no `BriefingAuto`, P-5). The stale line and failure state are that lane's own.
- Not on the group card: reply drafts and deadlines (they are proposals and items of that company; its Home shows them).
- No summary yet: "No summary yet for {Company}." plus a link "Open {Company} Home". Opening company Home is where the existing automatic run may start, under that company's rules.
- No model call, no new kind of run, no composer (G-7). Robert's options are in D-73.

> **Changed Nov 29, 2026** (D-73 answered: "yes when we select Nichola Group...summary needs to be combined....just like everything else"). These per-company cards are replaced by ONE combined card at the top of the attention column (`docs/specs/group-summary.md` §5, T-318 – T-319; default D-77 (a), keeping them folded is D-77 (b)). The text above describes version 1 as built.

### 9.7 Money by company

*Removed from group Home on Dec 2, 2026 (T-345, D-102 (a)); group Finance unchanged.*

**Reads:** per member with `laneGate(laneId).visible("finance")`, the two reads company Home makes (`loadFinance`, `apps/web/components/home-page.tsx:271-279`):
- `homeFinanceFor(g, laneId)` (`apps/web/lib/home-finance.ts:235`);
- `homeFinanceDetailFor(g, laneId)` (`apps/web/lib/home-finance-detail.ts:87`); **as built (T-310, Nov 29, 2026): not called, because the table shows none of its figures; see `docs/plan-review.md`;**
- with the same rule that an outage is shown only to a holder of that lane's finance view (`hasFinanceView`, `apps/web/lib/home-finance.ts:252`).

**Shown:** a table with one row per company whose result is not `no_access` or `hidden`.
- Columns: Cash (book balance), AR more than 30 days past due, P&L month to date (net).
- Each cell uses that company's `financeCards(view)` text (`:155`): value, "As of …", caveats ("Excludes 2 unmapped accounts", "Excludes payroll accounts"), or the company's empty-state text ("Connect QuickBooks in Settings" linking to `/{lane}/settings`).
- The company name links to `/{lane}/finance`.
- Caption, always shown: **"By company. Not a group total. Only companies with finance in the portal are listed."** As built (T-308 review, Nov 29, 2026): the last sentence reads **"Only companies whose finance you can see are listed."** No company is named as missing, because a role without the finance view must not learn whether finance exists there.

**No total row in version 1.** A group total would be computed somewhere other than one company's SQL, which rule 7 does not cover. It also cannot be computed in SQL without a function that takes several lanes, which G-2 forbids. Today only `PKG` has QuickBooks: `NC` is mail and calendar only (backlog D-50, T-265). So a "Nichols Group cash" figure would equal Pub K Group's alone, labelled as the group's, which misleads. A total also needs rules that do not exist yet:
- one currency (the formatter assumes USD, `apps/web/lib/home-finance.ts:83`);
- one as-of basis (each company syncs at a different time);
- the same accounting method;
- no shared bank accounts counted twice (D-18 flags shared accounts, `CashAccount.shared`);
- intercompany balances (architecture M3 lists NL↔PK intercompany as its own report).

The options are D-72 for Robert. T-317 builds his answer if it is "yes".

**When no company has finance** (or none the person may see), the section is not drawn.

**One company with finance, one without** (today's case): the table has one row (Pub K Group) and the caption. Nothing is drawn for Nichols Capital, and the layout has no empty column.

### 9.7.1 Sum of the companies shown (D-72, T-317)

*Removed from group Home on Dec 2, 2026 (T-345, D-102 (a)); group Finance unchanged.*

Saurabh, Nov 29, 2026, answering D-72 (verbatim): "D72 - total". Taken as option (b) of Q-R2. This reverses "No total row in version 1" above for one row only. It is a sum of the figures shown, not a consolidation: no intercompany amounts are removed (option (c) stays a finance project of its own).

**When the row is drawn.** Only when **two or more** companies are drawn in the section (the `ok` results that `GroupMoney` already draws, `apps/web/components/group-home-money.tsx:47`). With one, there is no row and the version-1 caption stays. Today only Pub K Group has QuickBooks (NC is mail and calendar only, backlog D-50), so **in production the row does not appear until a second company has finance**.

**Input: the view, not the cards.** The pure function takes, per drawn company, the `HomeFinanceView` that `readFinance` already read (`FinanceRead.finance`, `apps/web/lib/group-home.ts:168`). Not `financeCards(view)` (`apps/web/lib/home-finance.ts:155`), because the cards hold formatted text ("$" and commas, `formatMoney`, `:85`) that would have to be parsed back, and they drop what the conditions need: the shared-account flag (`CashAccount.shared`, `:12`), the P&L method, month and payroll flag, and the unmapped counts. No new read and nothing given to a model.

**Exact decimals.** `core.home_finance` returns `cash_total`, `ar_over_30` and `pnl_net` as `numeric(18,2)` (`supabase/core/supabase/migrations/20261122100000_finance_page.sql:100-114`). The app turns them into JavaScript numbers today (`num`, `apps/web/lib/home-finance.ts:30`; it accepts a JSON string or number; which one PostgREST sends for `numeric(18,2)` was not checked by the planner). T-317 keeps, next to each number, its exact text: `cash.totalText`, `ar.over30Text`, `pnl.netText`, set in `toHomeFinance` (`:56`):
- a JSON string is kept when it matches `^-?\d{1,16}(\.\d{1,2})?$`;
- a JSON number `n` becomes `String(n)` (the shortest text that reads back as the same number), kept only when it matches `^-?\d{1,13}(\.\d{1,2})?$` (at most 15 significant digits, where that text is the decimal SQL sent);
- otherwise null: that company's figure counts as missing for the sum, reason "cannot be added exactly".

The sum is done in whole cents with `BigInt` from those texts (never `Number`, `parseFloat` or floating point) and formatted by a small exact formatter in the same style as `formatMoney` ("$1,234.56", "-$20.00"). Existing callers of the numbers are unchanged.

**The function.** `sumShown(rows)` in `apps/web/lib/group-money-sum.ts` (a group file, pure: no I/O, no clock). `rows: readonly { laneId; laneName; finance: HomeFinanceView }[]` in the drawn order. Returns, per column (`cash`, `ar30`, `pnl`), either `{ value: string; asOf: string }` or `{ notShown: string }`. Each column is decided on its own. The first failing condition gives the reason; the cell shows **"Sum not shown: {reason}"**:

| # | Condition (any drawn company) | Columns | Reason text |
|---|---|---|---|
| 1 | The figure is missing: state not `ok`, a `reason` set, the value null, or no exact text | all | "no figure for {Company}" (several: "no figure for {A} and {B}") |
| 2 | No as-of time: cash `cash.asOf ?? asOf`, AR `asOf`, P&L `pnl.asOf ?? asOf` (the same choice as `asOfFor`, `home-finance.ts:169`) | all | "no as-of time for {Company}" |
| 3 | The as-of times are on different New York calendar days (`localDate(at, "America/New_York")`, `packages/modules/briefing/src/domain/time.ts:104`) | all | "the figures are not from the same day" |
| 4 | The P&L months differ (`pnl.start` or `pnl.end` not equal) | pnl | "the months differ" |
| 5 | The P&L accounting method differs, or is null for one (`pnl.method`) | pnl | "the accounting methods differ" / "accounting method unknown for {Company}" |
| 6 | A bank account is flagged shared (`cash.accounts[].shared`: listed under more than one owner, or its entity is another company's, `supabase/core/supabase/migrations/20261121100000_cash_from_bank_balances.sql:6-7, 727`) | cash | "a bank account is shared between companies" |
| 7 | A caveat on the figure: cash `unmapped > 0`, AR `unmapped > 0`, P&L `partial` | the column | "{Company} {the caveat as the card says it, first letter lower case}", e.g. "Pub K Group excludes 2 unmapped accounts" |
| 8 | The QuickBooks connection needs attention (`connectionStatus` `reconnect_required` or `degraded`) | all | "{Company}'s QuickBooks figures may be out of date" |

- The Sat–Fri business week (rule 11) is not used: cash and AR are point-in-time figures and P&L is month to date; no weekly figure is in this section.
- **Currency** is not carried by the data. AR is filtered to USD in SQL (`20261121100000_cash_from_bank_balances.sql:749`; the money tables' rule, `20261104130000_fin_ledger_review_fixes.sql:15-18`); the cash total from bank balances has no currency filter that the planner found. Every row already shows "$" (`home-finance.ts:83`). The sum adds no assumption that the rows above it do not already make; this is a known limit, not a condition.
- A shared bank account in two **different** QuickBooks files cannot be detected (the flag is per company mapping). Known limit, said in the caption.

**The row.** Header cell "Sum of the companies shown". Cash cell: the value, then "book balance" (rule 7), then "As of {the earliest of the summed as-of times}". AR and P&L cells: the value and the same "As of" rule; P&L adds "Net, {month}". A "Sum not shown: …" cell has no figure. On a phone the row is one more card, titled the same.

**Caption** when the row is drawn: **"By company, with the sum of the companies shown. Not a consolidation: amounts between the companies are not removed. Only companies whose finance you can see are listed and summed."** When the row is not drawn, the version-1 caption stays.

**Who sees what.** The sum covers exactly the drawn companies: a company whose finance the person cannot see (`no_access`, `hidden`, or an outage they may not be told about) is neither drawn nor summed nor named. The caption's last sentence says the sum is of what they can see, without naming or counting anything else. With only one company left, no row.

**Never** stored, cached, logged (no figure in any log line) or given to a model. No SQL, no new read.

**Group Finance (T-314)** keeps "no total" until D-79 is answered (default: the sum is on group Home only until Robert has seen it).

**Tests (T-317).** Exactness: "0.10" + "0.20" = "0.30"; "9999999999999.99" + "0.01"; negatives; a number input and a string input give the same text; a value outside the exact range is "cannot be added exactly". Each condition 1 – 8 with the exact reason text, and the order between them. Fewer than two companies: no row, old caption. A person without one company's finance view: the row sums the others (when two remain) and no text names the hidden company. A source scan of `group-money-sum.ts`: no `Number(`, `parseFloat`, `parseInt` or `Math.` on figure text. The T-310 test "no number shown in the section is not one of the per-company SQL values" is narrowed: outside the sum row it still holds; inside it, each value equals the exact sum of the column. The guard's pinned allow-list gains only what the new file needs (for example `localDate` from `@nichols/briefing/domain`).

### 9.8 States

| Situation | What the person sees |
|---|---|
| One company's reads fail (outage) | Its rows are absent from the merged lists. One line at the top of the section: "{Company}: could not be loaded. Reload in a minute." The other company's rows show normally. Logged per lane (§13.5). |
| One company has no mailbox connected (Coverage says nothing is set up) | Under the attention list: "{Company}: no mailbox connected", linking to `/{lane}/settings` for owner and admin_technical; plain text for others. The other company's rows show. |
| One company's mailbox needs reconnecting | The company's existing Coverage line, prefixed with the company name and linking to its Settings. Reconnect happens there (G-9). |
| The person's role in one company gives no mail or calendar view | That company contributes nothing to that section, with no line (the person must not learn what they cannot see). |
| A company hides a module (`limit_to_enabled_modules`) | That company is `hidden` for that section; nothing is drawn for it. |
| Membership removed while the page is open | The next render (navigation, or the 5-minute auto-refresh) reads `listLanes()` again. The company's rows disappear. Fewer than two left → `redirect("/")`. A stale link already on screen (Open, Review) leads to a company page that re-checks access and answers 404 (`apps/web/lib/lane-page.ts:30-35`). |
| A company added while the page is open | It appears on the next render. |
| Name setting removed (option switched off) | The next request to any `/group` page redirects to `/`. The switcher no longer lists the entry. |
| Every company empty (no mail, no events, no finance) | Each section's existing empty text, with no company chips. |

## 10. Side menu, switcher and iPhone

### 10.1 Company switcher

- `LaneSwitcher` (`packages/ui/src/components/lane-switcher.tsx`) gets an optional `group?: { name: string; href: string; current: boolean }` prop. When present, the group is the **first** item of the list, followed by a separator and the companies in their existing order. Its comment "No 'all companies' option" (`:11`) is updated.
- A person who has the group always has two or more companies, so the list is always the disclosure (never the one-company static label, `:36-43`).
- The summary text is the group name when `/group` is open.
- Keeping the page when switching (today the segment is kept, `:54`):
  - from a company to the group: `/group/{segment}` when the group has that page, otherwise `/group`;
  - from the group to a company: `/{lane}/{segment}` (a company that hides that module redirects to its Home, `requireModule`, `apps/web/lib/lane-modules.ts:76-79`).
- T-304's menu closing (`data-menu`, `MenuDismiss`) applies unchanged.

### 10.2 Shell scope

`AppShell` (`packages/ui/src/components/app-shell.tsx`) builds every link from `currentLaneId` (`activeKey(currentLaneId, pathname)` `:53`, `laneHref(currentLaneId, …)` `:85`, `:139`). It gets a `scope` prop instead:
- `{ kind: "lane"; laneId }`, which behaves exactly as today;
- `{ kind: "group"; name; pages: readonly NavKey[] }`.

`nav.ts` gains `scopeHref(scope, segment)` and `activeKeyIn(base, pathname)` next to `laneHref` and `activeKey` (`packages/ui/src/lib/nav.ts:96-107`). Company pages pass `{ kind: "lane" }` and must render byte for byte as before (snapshot test).

### 10.3 Side menu in the group view

- Entries: only the pages that have a group version, in `SIDE_MENU` order. Version 1: **Home, Contacts**. Later: Inbox, Calendar, Finance, Messages as T-312 – T-315 ship.
- An entry is shown only when at least one member company shows that module (`laneGate(laneId).visible(m)` for some member). Example: group Finance is hidden when no member shows Finance.
- Not in the group menu: Claude, ChatGPT, Tasks, Settings (per company).
- Under the menu, one line: "Settings, approvals and the assistant are in each company." The switcher is right above it.
- No Messages "new" dot in the group view (`MessagesDot` is per lane, `apps/web/components/shell.tsx:35`).

### 10.4 iPhone

*Removed from group Home on Dec 2, 2026 (T-345, D-102 (a)); group Finance unchanged.*

- Header band: the switcher chip shows the group name, and the page title as today.
- Bottom tabs: the `MOBILE_TABS` entries that have a group page (version 1: Home), then More. More (`/group/more`) lists the group pages and then "Open a company" with one link per member.
- Group Home order on the phone (one DOM, CSS `order`, as company Home): approvals by company → Needs your attention → Today → Next 7 days → Money by company (stacked: one card per company with its three figures, "book balance" in full) → Summaries (each folded under "{Company} summary", open/closed state not persisted, P-8).
- *Changed Nov 29, 2026 (D-73, `docs/specs/group-summary.md` §5.4): the order becomes approvals → the combined summary card → Needs your attention → Today → Next 7 days → Money by company (with the sum card of §9.7.1 when drawn). The folded per-company summaries go (D-77 (a)).*
- Every row's company chip stays visible at 375 px. Long company names wrap; they are never cut.
- Tap targets are at least 44 px (`min-h-11`, as elsewhere).

## 11. Later versions (order and design)

The order is by cost and risk: read-only SQL first, live provider reads last.

### 11.1 Calendar (T-312), cheapest

- `calendarFor(g, laneId, period)` per member (`apps/web/lib/calendar-page.ts:170`), already per person, both providers, de-duplicated within the lane.
- Merge: events of every member, the same invitation drawn once with both chips (P-6), each event coloured by its account. The legend groups accounts under company names.
- Cap: `EVENT_CAP` (500, `:12`) per company, and the "more than shown" note per company.
- Day, Week and Month views and the `?view=&date=` links as today, under `/group/calendar`.
- States per company as §9.8 (not connected, no access, unavailable, reconnect named with a link to that company's Settings). *(As built, Nov 30, 2026: a company where the person's role has no calendar draws NO line, as §13.2 test 2 requires; "no access" in this list is read as "absent". The Calendar opens on Week on every device; `?view=day` works.)*
- Event panels open the event's links. No calendar action exists in the group view.

### 11.2 Inbox (T-313)

- `inboxFor` per member (`apps/web/lib/inbox.ts:128`) with the same filter (all, unread, important).
- Merge: newest first, ties by group order then message id. *(As built, Nov 30, 2026: ties go by company order and then by the company's own SQL order, never a re-sort by id in JavaScript, which could disagree with the database's ordering and break the keyset. A company's cursor survives a failure of its read. An `end` cursor is honoured only after the module check. "Still waiting" has no paging: its loader returns every waiting thread.)*
- **Paging:** each lane keeps its own keyset cursor (`before`, `id`, `:125`). The group cursor is one `(before, id)` pair per lane in the URL (`?c.NC=…&c.PKG=…`, each validated by `parseInboxQuery`'s rules; a code not in the group is ignored). A page shows the newest 50 of the per-lane pages, and each lane's cursor advances only past its own shown rows.
- "Still waiting" (`?view=waiting`) uses `waitingFor` per lane, merged newest first.
- Opening a row goes to `/{lane}/inbox/{messageId}`. The body is read there, live, by the company page (rule 6 unchanged). The group Inbox reads no body.

### 11.3 Finance (T-314)

- `/group/finance`: for each member with Finance, its Overview figures side by side from the same reads as `apps/web/components/finance-page.tsx:38-50` (`homeFinanceFor`, `homeFinanceDetailFor`, `financePnlFor`, `financeOverviewFor`) and the same outage rule.
- One card column per company with its own "as of" and source chip.
- The period toggle (`?period=`) applies to every company.
- Receivables, Invoices & payments and Cash stay per company: each company card links to `/{lane}/finance/receivables|weekly|cash`. Those pages have per-company layouts and week bases that are not merged.
- Caption and no total, as §9.7. With only `PKG` on QuickBooks the page shows one company and the caption.

### 11.4 Messages (T-315), most expensive (live Microsoft Graph reads, live updates)

- `/group/messages` shows the merged chat list: each member's existing Teams chat-list read (`messagesState` and the chat-list loader, `apps/web/components/messages-page.tsx:24`), newest first, each row with company chip and account label, as D-70 does for two accounts.
- Opening a chat navigates to `/{lane}/messages?conn=…&chat=…`. Reading, sending (Send = approval, D-65) and the live updates stay on the company page.
- No group Graph subscription. No group unread dot.
- *(As built, Nov 30, 2026, after the security review:)* each company's chat-list read has a deadline of 8 seconds in the group; past it that company shows "could not be loaded" with a link to its Messages page and the other companies' rows are drawn. The first page of chats per company only, with a "more chats" line into the company.
- Each company's Graph reads run under that company's connection limits.

### 11.5 Contacts (with T-307)

The group Contacts page is the same placeholder every company shows (`apps/web/app/[laneId]/contacts/page.tsx`). It is not a module, so it is always listed.

## 12. Performance

- **Header first.** The group header waits only for `loadGroup()`, which is one `listLanes` read already made by the layout and memoised.
- *(As built, Nov 30, 2026, T-325:)* after the access check every company's reads for a page start in ONE step; a company that hides the page's module has its first read started beside its module list and the answer dropped (as the company pages do since T-276; module hiding is a display setting, not an access control, and no provider call starts before the module list has answered). The layout draws the shell without waiting for the module lists; the optional menu entries arrive into reserved slots. Measured locally: the heading about 0.1 s after a menu click, every section in 0.4 to 0.7 s, no group page slower than its company page.
- **Fan-out in parallel.** For each member, the reads start together (`Promise.allSettled` across lanes, and inside each lane the same `Promise.all` company Home uses). Finance reads start as early as company Home's `startFinance` does (`apps/web/components/home-page.tsx:282`), per lane.
- **Streaming (as T-276).** Each section has its own `Suspense` boundary.
  - Per-company sections (approvals lines, summaries, money rows) stream **per company**: each company's card or row has its own boundary, so a slow company never holds a fast one.
  - Merged lists (attention, Today, next 7 days) need every member's answer. They wait for `allSettled` inside their own boundary, behind the existing skeletons. Their worst case is the slowest company's existing Home read, not the sum.
- **No duplicate reads.** `briefingFor` and `latestBriefing` are read once per lane and shared by §9.4 – §9.6. `laneGate` and `laneConfigRow` are already memoised per lane and request.
- **Budget:** with two companies, about twice company Home's reads in parallel. The server has one core: the build task measures `SERVER_TIMING=1` locally and records the numbers in the PR. A target is not set before that measurement (Q-S4).
- **No polling** other than the existing 5-minute `router.refresh()`.

## 13. Security

### 13.1 Why cross-lane leakage cannot happen

- `NC` and `PKG` share one database and one user token. The router returns a client with the user's token for each lane (`packages/core/src/lane-router/index.ts:115-122`), and RLS would return rows of **every** lane the person may read to a query with no lane filter. The group view therefore **never issues a query of its own** (§8): every read goes through an existing loader whose SQL function takes `p_lane` and filters by it, and those functions' cross-lane pgTAP tests already exist.
- Every member lane comes from this request's `listLanes()` (RLS: member at AAL2, enabled, served, `core` plane) and is opened again by `requireLane` in its loader. A lane not in the list cannot be named: nothing reads a lane code from the URL or a form on group pages (the Inbox cursor keys of §11.2 are ignored unless the code is a member).
- Role and view limits inside a company are the company's own (the per-lane SQL answers `no_access`, nothing, or the person's own mail only, D-43).

### 13.2 Required tests (every merged list)

For each of: approvals lines, attention, Today, next 7 days, summaries, money (version 1); calendar, inbox, finance, messages lists (their tasks).
1. **Lacks one company.** A person who is a member of `PKG` only, with the name set, gets `redirect("/")` from `/group`. With a third synthetic lane: a person in `PKG` and `APK` but not `NC` sees no `NC` row, name, count or link. These are unit tests with fake loaders, plus an end-to-end test against local Supabase and the synthetic seed.
2. **Lacks a view in one company.** A member of both whose role in one lane has no mail (or finance) view sees no rows of that lane in that section and no line about it.
3. **Refused mid-request.** `requireLane` rejects for one lane after `listLanes` listed it: that lane contributes no rows, and the other company's rows are complete.
4. **`NL` never.** A synthetic person with an `NL` membership (seed) never sees `NL` in the group, the switcher's group members or any merged list. A unit test of `groupLanes` with a `dataPlane: "nl"` entry proves the same; a test with `GROUP_VIEW_LANES=NL,PKG` proves it too.
5. **The setting cannot widen.** `GROUP_VIEW_LANES` naming a lane the person is not a member of adds nothing.

### 13.3 Structural tests

- A source scan test: `apps/web/lib/group-*.ts`, `apps/web/components/group-*.tsx` and `apps/web/app/group/**` contain no `.rpc(`, `.from(`, `.schema(` or import of `@nichols/core/lane-router`, `briefing-actions`, `briefing-auto` or any AI provider.
- A fake-loader test: each per-lane loader is called once per member with exactly that member's `laneId`, never with `"group"`, an array or an undefined lane.
- No React `cache()` key, sessionStorage key or log field contains the word `group` or the group name (scan plus test). Log lines carry `laneId` only.

### 13.4 Actions

- Version 1 writes nothing (no server action under `apps/web/app/group/`; test).
- **T-316 (Nov 30, 2026): Reply on a group Home row.** The precise statement that replaces "writes nothing" for group Home: (1) no server action, no route handler and no `fetch` in any group file; (2) the only write a group page can lead to is a reply proposal, made by the person's own click and submit in company Home's existing drawer, through `/api/lanes/{row's lane}/approvals`, whose server side is unchanged and decides everything (the lane from the path, the role in that lane, the connection from the message under RLS, the policy; the request body carries the message id and never a lane or connection id); (3) the control on a row is built from that row's own lane, connection and message and from nothing else; an address (`?reply=`) never opens a drawer on a group page; (4) the guard pins the three import edges (attention list → Reply control → drawer → client helper) with the imported names, pins the two files a walk may start from (`app/group/page.tsx`, `components/group-home-attention.tsx`), keeps every other write module denied, and bans the approvals module and its dependencies by name in every group file (the Microsoft reply check reaches the group as one read-only function, `lib/reply-microsoft-live.ts`). Group Calendar, Inbox, Finance, Messages and Contacts reach no reply module. Step-up for Send returns the person to that company's own Home. *(Nov 29, 2026: stays true for the combined summary's Part A and for the money sum. Only the optional Part B of `docs/specs/group-summary.md` adds ONE pinned action file, `apps/web/app/group/combined-summary-actions.ts`, whose three exports take no argument and write only the person's own combined-summary rows; the guard changes are listed in its §6.7.)*
- Every action link points into `/{lane}/…` of the row's own company, whose page runs its own checks and the approval path (rule 5).
- T-316 (inline Reply) reuses the existing reply drawer and proposal route with the row's `laneId`, connection and message ids. It gets a full security and code review (approvals path). The drawer title says "Reply from {mailbox} in {Company}".

### 13.5 Logs and errors

- A failure in one lane logs `[group] section unavailable { laneId, section, error: <name> }`. There is no subject, sender, title, figure or group name in any log line.
- Errors from one lane are never shown inside another lane's section.

### 13.6 Review depth

App code on data access: a full security and code review for T-306, T-307, T-311, T-313, T-316 and T-317. Fix every BLOCKER and HIGH before done.

## 14. Accessibility

- The company chip is text (not colour only). The row's accessible name includes the company ("Open in Pub K Group: {subject}").
- The switcher's group item is a link in the same list. `aria-current` marks the open one, and the separator is decorative (`role="separator"` on a non-link item, or a border on the first company).
- Section headings: "Needs your attention", "Today", "Next 7 days", "{Company} summary", "Money by company". The page has one `h1`.
- Per-company "could not be loaded" lines are text inside the section, not toasts.
- Contrast: the existing tokens. The chip text pair is ≥ 4.5:1 in light and dark (tested as T-303 tests tokens).
- Keyboard: every row action is reachable in order. Folded summaries on the phone are native `<details>` and work without JavaScript.

## 15. Edge cases

1. **Same company name twice** (two lanes with one display name): the chip shows the name and, only then, the code in parentheses.
2. **A company with a very long name:** it wraps in the chip and the switcher, and is never truncated (as the brand rule of T-240).
3. **Different `fresh_hours` per company:** the note text in §9.4, step 4.
4. **One company's summary says "no reply needed" for a thread that also exists in the other company's mailbox:** only that company's row is removed (each summary acts on its own lane).
5. **All five top items from one company:** allowed. The "{n} more in {Company}" links show the rest.
6. **The same invitation in both companies, with a different meeting link:** two rows (the existing rule says different links mean different meetings).
7. **An all-day event in one company and a timed event in another:** no overlap flag (all-day events are not compared, as in `analyzeDay`).
8. **DST change days:** the window is each lane's `eventsWindow` over one `now`, the same code as company Home.
9. **`GROUP_VIEW_NAME` set but malformed:** the existing env validation's behaviour for an invalid optional variable applies (not checked by the planner; T-306 reads `packages/core/src/env/` and follows it). Whatever it does, a malformed name is never drawn: if the start is not refused, the value counts as unset (option off) and one log line gives the variable **name** only.
10. **A lane disabled in the registry while the page is open:** it drops out of `listLanes` on the next render (as a removed membership).
11. **A person with three or more companies:** everything above is n-ary. The chip and the order are by code.
12. **Typed route params:** nothing under `/group` reads a `laneId` param.
13. **`/group/` with a trailing slash, `/group?x=`:** the same page (Next's handling). Unknown query keys are ignored.
14. **A lane later named with the code `GROUP`:** reachable at `/GROUP` only; no clash (§6.1).

## 16. Acceptance tests (Given / When / Then)

Version 1 (T-306 – T-311):
1. Given `GROUP_VIEW_NAME` is unset, when a member of `NC` and `PKG` opens any page, then the switcher has no group entry, and `/group` redirects to `/`.
2. Given `GROUP_VIEW_NAME="Nichols Group"` and a person who can open `NC` and `PKG`, when they open the company list, then "Nichols Group" is the first item, above "Nichols Capital" and "Pub K Group", and choosing it opens `/group`.
3. Given the same setting and a person who can open only `PKG`, when they open the list, then there is no group entry, and typing `/group` redirects to `/`.
4. Given a signed-out visitor, when they open `/group`, then they are sent to `/sign-in?next=/group`. Given an AAL1 session, then to `/mfa`.
5. Given a person with an `NL` membership in the seed plus `NC` and `PKG`, when they open `/group`, then no `NL` name, row, count or link appears anywhere on the page or in the group entry.
6. Given `/group` is open, when the proxy runs, then the response is not 404 (`group` is a reserved segment) and the lane verdict is not called.
7. Given attention items in both companies, when group Home renders, then at most 5 rows show, ordered by band, then newest, then company order; each row has its company chip; and "N more in {Company}" appears per company with unshown items.
8. Given a `PKG` thread that `PKG`'s summary marked "no reply needed", when group Home renders, then that thread is not in the list and the next `PKG` or `NC` item moves up.
9. Given the person's `NC` role has no mail view, when group Home renders, then no `NC` attention row and no `NC` mail line appear.
10. Given `NC`'s reads fail, when group Home renders, then "Nichols Capital: could not be loaded. Reload in a minute." shows once per affected section, and every `PKG` row shows.
11. Given a meeting with the same title and times in the `NC` and `PKG` calendars, when Today renders, then it is one row with both chips. Given two different overlapping meetings in `NC` and `PKG`, then each carries "Overlaps a {other company} meeting".
12. Given "Next 7 days", then the header gives meetings per company and no total.
13. Given saved summaries in both companies, when group Home renders, then two cards titled "{Company} summary" show with no Regenerate control, and no request to the briefing actions is made (network check in the end-to-end test). *(Replaced by T-319, Nov 29, 2026: one combined card, `docs/specs/group-summary.md` §10 tests 1 – 6; the network check stays.)*
14. Given only `PKG` has QuickBooks, when group Home renders on desktop, then "Money by company" has one row (Pub K Group) with Cash labelled "book balance", "As of" per figure, the caption "By company. Not a group total. Only companies whose finance you can see are listed." (as built; first written as "Only companies with finance in the portal are listed."), and no total row. *(Still true after T-317 with ONE company: the sum row needs two, §9.7.1.)*
15. Given a person without the finance view in `PKG`, then "Money by company" is not drawn and no text says finance exists.
16. Given an attention row from `PKG`, when the person activates Open, then `/PKG/inbox/{messageId}` opens; given the person lost `PKG` membership meanwhile, then that page answers 404.
17. Given `/group` is open and the person's `NC` membership is removed, when the 5-minute refresh runs, then the page redirects to `/` (one company left).
18. Given a phone width of 375 px, when group Home renders, then the order is approvals, attention, Today, next 7 days, money cards, folded summaries, and every chip is readable and not cut.
19. Given the source scan test, then no group file makes a direct database call or imports the lane router, briefing actions or an AI provider.
20. Given fake loaders, then each is called once per member with that member's lane code and never with "group".
21. Given any `/group` page, then the side menu shows only group pages (Home, Contacts in version 1); switching to a company keeps the page when the company has it, otherwise opens its Home.
22. Given company pages, then their rendered shell and Home are unchanged (snapshot tests from before T-307).

Later versions:

23. (T-312) Given events in both companies, when `/group/calendar?view=week` renders, then the events of both show with company-grouped legend, and the same invitation is drawn once.
24. (T-313) Given 60 messages in `NC` and 60 in `PKG`, when the group Inbox pages forward twice, then every message appears exactly once, newest first, and each cursor key outside the group is ignored.
25. (T-314) Given only `PKG` on QuickBooks, when `/group/finance` renders, then one company card shows with its figures and the caption, and no total.
26. (T-315) Given Teams chats in both companies, when `/group/messages` renders, then one merged list shows with company chips, and opening a chat goes to the company's Messages page.
27. (T-317) Given two companies drawn in "Money by company", both `ok`, figures from the same New York day, the same P&L month and method, no shared account, no caveat and no connection warning, then a row "Sum of the companies shown" shows each column's exact sum, cash labelled "book balance", "As of" the earliest summed time, and the caption "By company, with the sum of the companies shown. Not a consolidation: amounts between the companies are not removed. Only companies whose finance you can see are listed and summed."
28. (T-317) Given one company's cash figure has the caveat "Excludes 2 unmapped accounts", then the cash cell of the sum row reads "Sum not shown: {Company} excludes 2 unmapped accounts" and the AR and P&L cells are decided on their own.
29. (T-317) Given the two companies' cash as-of times fall on different New York days, then the cash cell reads "Sum not shown: the figures are not from the same day".
30. (T-317) Given a person who holds the finance view in only one of two companies with finance, then no sum row shows, the version-1 caption shows, and no text names or counts the other company.
31. (T-317) Given figure texts "0.10" and "0.20", then the sum shown is "$0.30" (no floating point anywhere in the path).

## 17. Open questions (each has a default; building is not blocked)

For Saurabh:
- **Q-S1** Should `/` open "Nichols Group" for a person who has it? Default: no, it stays the first company (P-9). If yes: a small change in `apps/web/lib/landing.ts`.
- **Q-S2** The same meeting in two companies: one row with both chips (default, P-6) or two rows?
- **Q-S3** Should the attention list reserve at least one slot per company (so one busy company cannot fill all 5)? Default: no, a pure ranking across companies.
- **Q-S4** Acceptable group Home load time on production? Default: measured in T-311 and reported; no target before the measurement.
- **Q-S5** The name for production: "Nichols Group" (from your message) as `GROUP_VIEW_NAME`. Default: that exact text (H-090).

For Robert:
- **Q-R1** Who may use the group view: anyone with two or more companies (default, G-1) or the owner only (architecture §5.4 "consolidated views" for the owner)? Either way it adds no access. Owner-only would be one role check per member lane in `loadGroup`.
- **Q-R2 = D-72** Group money totals. Options:
  - (a) none, side by side only (**default**);
  - (b) a "Sum of the companies shown" row, computed by one tested server function from each company's SQL figures, shown only when every figure is present, is USD, has the same as-of business day and the same accounting method, and no shared bank account is involved; otherwise "Sum not shown: …". Labelled "book balance" for cash;
  - (c) a true consolidation with intercompany eliminations, which needs Sophie's rules and is a finance project, not this view.
  - **Answered Nov 29, 2026 by Saurabh: "D72 - total"**, taken as (b); specified in §9.7.1; T-317 approved. Robert's own view was not seen by the agent.
- **Q-R3 = D-73** One summary for the whole group. Options:
  - (a) each company's own summary under its name (**default**);
  - (b) a composer call that sees only the summaries the companies have already produced, only when every included lane's `cross_lane_summary_allowed` is `summary` (a column that exists, `supabase/core/supabase/migrations/20261031041722_lanes_and_lane_policies.sql:82-83`, today `none` for PKG in `supabase/core/bootstrap/production-pkg.sql:17`, and read by no code yet). It needs its own spec: where the result is stored, since storage is per lane;
  - (c) one model call over both companies' mail and calendar facts: not recommended (two lane policies in one prompt).
  - **Answered Nov 29, 2026 by Saurabh: "yes when we select Nichola Group...summary needs to be combined....just like everything else".** Specified in `docs/specs/group-summary.md`: the default builds one card combined by rules with no model (Part A, which is how everything else on group Home is combined); option (b) above becomes its Part B, waiting on D-74. Robert's own view was not seen by the agent.

## 18. Sub-tasks

| Task | Title |
|---|---|
| T-306 | Group view: the setting, the company set, the access check and the reserved `/group` segment |
| T-307 | Group view: switcher entry, shell scope, group side menu, iPhone tabs, More and Contacts pages |
| T-308 | Group Home: Needs your attention across companies |
| T-309 | Group Home: Today and next 7 days across companies; approvals by company |
| T-310 | Group Home: each company's summary and money by company; phone order |
| T-311 | Group Home: security and end-to-end pass (version 1 done) |
| T-312 | Group Calendar |
| T-313 | Group Inbox |
| T-314 | Group Finance (by company) |
| T-315 | Group Messages (merged chat list; opens in the company) |
| T-316 | Group Home: Reply on a row, in the row's company (optional) |
| T-317 | Group money: sum of the companies shown (D-72 answered "total"; §9.7.1) |
| T-318 – T-324 | One combined summary (D-73 answered "yes"): `docs/specs/group-summary.md` §12 |
