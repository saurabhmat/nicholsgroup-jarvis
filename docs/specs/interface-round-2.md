# Spec: Interface changes, round 2 (T-345, T-346, T-347)

Planner, Dec 2, 2026. Requested by Saurabh on Dec 2, 2026 (backlog "Phase B15"). Status: **proposed** (the tasks T-345, T-346 and T-347 are approved by Saurabh: D-102 (a), D-103 (b), D-104 (b); this document and the build tasks it adds are for the builders and are not an approval of anything else).

Three parts, each ending with numbered build steps and tests:

- **Part 1, T-345.** Every QuickBooks figure and QuickBooks figure state leaves company Home and group Home. The Finance pages are not changed.
- **Part 2, T-346.** The side menu entry "Inbox" becomes "Messages", with "Mail", "Teams" and "Messages" under it. Same on iPhone and in the group view. Addresses do not change.
- **Part 3, T-347.** Mail opens in a reading pane on the right, like Outlook, with Reply, Reply all and Forward. Every send goes through `packages/modules/approvals`.

T-348 (WhatsApp) is **not** specified here. It waits for D-106. Part 2 only makes sure the third menu entry can take it later without another menu change.

Every "today" claim names a file and line on `agent/T-345` (Dec 2, 2026). Line numbers drift; the builder re-reads before editing.

Rules that apply throughout (CLAUDE.md): 1 (every read and action takes `laneId`), 2 (no company-specific code; labels generic), 3 (no new table here), 4 (connectors only), 5 (approvals only for writes), 6 (no stored mail bodies), 7 (figures from SQL; book balance), 9 (retrieved content is untrusted), 10 (synthetic data only: "Alpha Co", "Beta Co", `example.test`), 12 (never touch production).

---

## Part 1: Home without QuickBooks figures (T-345)

### 1.1 Purpose and scope

Saurabh, Dec 2, 2026, verbatim: "remove the financials from quickbooks". Answer to D-102: "(a) ... financials leave the home pages but stay in Finance page".

- **In scope:** company Home (`/[laneId]`) and group Home (`/group`), on desktop and on the phone. Every QuickBooks figure, and every line that exists only to explain QuickBooks figures, is removed. The reads behind them are no longer started from Home. Dead code is deleted.
- **Out of scope:** the Finance pages (`/[laneId]/finance/**`, `/group/finance`), the SQL functions (nothing is dropped), Settings → Connections, the Approvals page.

### 1.2 Every QuickBooks place on Home, and its fate

| # | Place (today) | Where | Fate |
|---|---|---|---|
| 1 | **Figure row** ("Key figures"): Cash (book balance), AR over 30 days, Bills due in 14 days, Net income · MTD | `apps/web/components/home-page.tsx:210-217` (slot `home-kpi-slot`), `KpiSection` `:288-291`; tiles built in `apps/web/lib/home-kpi-tiles.ts:53-88`; drawn by `apps/web/components/kpi-strip.tsx:15-33, 57-87` | **Goes** |
| 2 | **MRR tile** in the same row (Stripe; never a figure today: "Waiting for the Stripe sync"; shown only when a Stripe feed is connected) | `home-kpi-tiles.ts:89-97`, `apps/web/lib/home.ts:189-211` | **Goes with the row** (D-107 (1), default). Stripe is not QuickBooks, but the row exists only for figures and the tile never shows one; a Stripe figure belongs on Finance when it exists. |
| 3 | **QuickBooks strip** ("QuickBooks is not connected. Connect it to see cash, AR and bills." / "QuickBooks needs to be reconnected. Its figures may be out of date.") with Connect / Reconnect | `home-kpi-tiles.ts:38-51`, `kpi-strip.tsx:39-55` | **Goes** (it exists only to explain the figures). Connecting and reconnecting stay in Settings → Connections; the Finance page keeps its own "Connect QuickBooks in Settings" (`apps/web/lib/home-finance.ts:282, 321-334`). |
| 4 | **Finance section** (desktop only): cash by account, receivables aging, oldest invoices, P&L, "QuickBooks, book figures as of …" | `home-page.tsx:245-252` (slot `home-finance-slot`, `hidden … md:block`), `FinanceSlot` `:293-296`; `apps/web/components/home-finance-section.tsx` | **Goes** |
| 5 | **The finance reads** started by Home: `core.home_finance`, `core.home_finance_detail`, and (only during an outage) `core.allowed_lanes(p_view = 'finance')` | `startFinance` `home-page.tsx:59, 281-286`; `loadFinance` `:270-279`; `homeFinanceFor` `apps/web/lib/home-finance.ts:424-432`; `homeFinanceDetailFor` `apps/web/lib/home-finance-detail.ts:92-100`; `hasFinanceView` `home-finance.ts:441-449` | **No longer started from Home.** The SQL functions stay (Finance uses them). |
| 6 | **Home skeleton**: a slim KPI bar between the cards and news | `apps/web/components/page-skeleton.tsx:12-15, 25` | **Goes** (otherwise the skeleton-to-content swap jumps) |
| 7 | **Rule-based fallback summary** (shown only when there is no AI summary): one sentence on connection health, e.g. "QuickBooks needs attention in Settings." or "QuickBooks and Google are connected." | `apps/web/lib/home.ts:152-157`, drawn through `fallbackLines` at `home-page.tsx:220` | **Stays** (D-107 (2), default): it names a connection's health, not a figure, and is the same sentence for Google, Microsoft and Stripe. |
| 8 | **Job failure banner** (owner and admin_technical only): "QuickBooks sync", "Finance data processing", "QuickBooks reports" failed 3 times in a row | `apps/web/lib/job-failures.ts:24-26`, `home-page.tsx:199-209` | **Stays** (D-107 (2), default): an operational alert, no figure. |
| 9 | **Sync status dot** in the header | `apps/web/components/coverage-dot.tsx:19-63`; streams are mail and calendar only, `packages/modules/briefing/src/domain/sync-status.ts:72-73` | **Not affected** (it never names QuickBooks) |
| 10 | **AI daily summary** (saved briefing) | `home-ai-briefing.tsx`; the briefing module reads mail and calendar only (no finance import in `packages/modules/briefing/src`, only a test fixture mentions it) | **Not affected** |
| 11 | **"Needs your attention" rows** | mail only, subjects with figures masked (`home-page.tsx:9-10`); `toAttention` (`home.ts:262-313`) builds a "QuickBooks needs reconnecting" item, but `view.attention` is **not drawn** anywhere (no component reads it) | **Not affected** |
| 12 | **Approvals banner** ("N approvals waiting"): may count a `qbo.disconnect` proposal | `apps/web/components/approvals-waiting.tsx` | **Not affected** (an approval, not a figure) |
| 13 | **Auto-refresh** every 5 minutes (`router.refresh()`) | `home-page.tsx:85`, `HomeAutoRefresh` | **Stays**; after the change a refresh no longer re-reads finance |
| 14 | **Group Home "Money by company"**: one row per company (Cash book balance, AR more than 30 days past due, P&L month to date), each with "As of", caveats, and Connect links | `apps/web/app/group/page.tsx:28, 70-74`; `apps/web/components/group-home-money.tsx:70-126`; read by `readFinance` `apps/web/lib/group-home.ts:270-297` | **Goes** |
| 15 | **Group Home sum row** "Sum of the companies shown" and its caption (T-317, D-72) | `group-home-money.tsx:14-17, 77-78, 109-123`; `apps/web/lib/group-money-sum.ts` | **Goes** (it sums row 14) |
| 16 | **Group combined summary card**, attention, Today, Next 7 days, approvals lines | `apps/web/app/group/page.tsx:43-69` | **Not affected** (mail and calendar only; the combined summary reads no finance, `apps/web/lib/combined-summary-run.ts:7`) |
| 17 | **Menu entries "Finance"** (company and group) | `packages/ui/src/lib/nav.ts:28, 39, 130` | **Stay** (the Finance pages are untouched) |

Nothing on Home needs Saurabh beyond D-107 (two defaults; building goes on with them).

### 1.3 Home after the change

**Company Home, desktop (md and up)** (one DOM; order of the grid as `home-page.tsx:105` builds it, with rows 2 and 6 gone):

1. Header: date and company, greeting, sync status dot, auto-refresh, "Ask Jarvis".
2. Approvals banner (hidden at 0).
3. Grid row 1, full width: job failure banner and the "could not be loaded" alert (only when present).
4. Grid rows 2 to 4, two columns 2:1: left "Needs your attention" (`md:row-start-2 md:row-span-3`); right "Today" (`md:row-start-2`), then GovCon news (`md:row-start-3`); row 4 is the `1fr` filler.
5. Grid row 5, full width: Tasks at a glance.

New `grid-rows`: `md:grid-rows-[auto_auto_auto_1fr_auto]` (was `[auto_auto_auto_auto_1fr_auto_auto]`, `home-page.tsx:105`).

**Company Home, phone** (CSS `order`, one column): alerts (when present), Needs your attention (`order-1`), Today (`order-2`), GovCon news (`order-3`), Tasks (`order-4`). The setup banner and approvals banner stay above the grid as today.

**No empty band.** The news slot (`home-page.tsx:242`) and the Tasks slot (`:253`) get `empty:hidden`, as the alerts slot has, so a company without news or Tasks leaves no gap (today the KPI and Finance slots had it; the news slot did not and its `md:mb-5` drew a 1.25 rem band when empty).

**Skeleton** (`page-skeleton.tsx:17-33`): attention + calendar blocks, then the news and projects row. No KPI bar.

**Group Home, desktop:** header; approvals lines; grid: left two columns (combined summary card, then Needs your attention); right column (Today, Next 7 days). Nothing below.
**Group Home, phone:** approvals, combined summary, attention, Today, Next 7 days.

### 1.4 Reads no longer started from Home

Company Home stops calling, per render (and per 5-minute refresh):

- `core.home_finance` (through `homeFinanceFor`),
- `core.home_finance_detail` (through `homeFinanceDetailFor`),
- `core.allowed_lanes` with `p_view = 'finance'` (through `hasFinanceView`, only during an outage).

Group Home stops calling `core.home_finance` once per member company (`readFinance`, `group-home.ts:278-291`).

**Proof that nothing else on Home needs them:** after removing `KpiSection`, `FinanceSlot`, `loadFinance` and `startFinance`, no remaining import of `home-page.tsx` reaches `homeFinanceFor`, `homeFinanceDetailFor` or `hasFinanceView` (imports listed at `home-page.tsx:11-53`; `homeFor` reads connections, calendar and mail counts only, `home.ts:331-384`; `briefingFor`, `latestBriefing`, `loadNewsCard`, `loadRunState`, `jobFailureBannerFor` and `laneGate` read no `fin.*`). The group page keeps `readBriefings`, `readApprovals`, `readCombined` (`app/group/page.tsx:26-29`), none of which reads finance. The unit test of step 1.7 (5) proves it by recording every RPC.

**No SQL is dropped.** `core.home_finance` and `core.home_finance_detail` stay: the Finance page (`apps/web/components/finance-page.tsx:13-14`, its reads `homeFinanceFor` / `homeFinanceDetailFor`) and the group Finance page (`group-home.ts:533-549`) use them.

### 1.5 Code that loses its last user

Default (per the brief): delete dead code and its tests; keep what the Finance pages still use.

**Delete (file and its test):**

| File | Last user today | Test that goes |
|---|---|---|
| `apps/web/components/kpi-strip.tsx` | `home-page.tsx:28, 290` | `kpi-strip.test.tsx` |
| `apps/web/lib/home-kpi-tiles.ts` | `home-page.tsx:49`, `kpi-strip.tsx:6` | `home-kpi-tiles.test.ts` |
| `apps/web/components/home-finance-section.tsx` | `home-page.tsx:36, 295` | `home-finance-section.test.tsx` |
| `apps/web/components/group-home-money.tsx` | `app/group/page.tsx:13, 72` | `group-home-money.test.tsx` |
| `apps/web/lib/group-money-sum.ts` | `group-home-money.tsx:12` | `group-money-sum.test.ts` |

**Delete (inside a file that stays):**

| Code | Where | Why it is dead | Test lines that go |
|---|---|---|---|
| `KpiStripSkeleton` | `page-skeleton.tsx:12-15, 25` | only Home and the skeleton grid used it | `home-widgets.test.tsx:114-115` (that case) |
| `homeKpis`, `HomeKpi` | `apps/web/lib/home.ts:172-211` | only `home-kpi-tiles.ts:94` | `home.test.ts:235-253` (`describe("homeKpis")`) and the import at `:2` |
| `homeSectionAsOfLine` | `apps/web/lib/home-finance.ts:143-146` | only `home-finance-section.tsx` | its cases in `home-finance.test.ts` (import at `:4`) |
| `readFinance`, `readFinanceWith`, `FinanceRead` | `apps/web/lib/group-home.ts:270-297` (and the comment `:152`) | only `app/group/page.tsx:28` and `group-home-money.tsx:9` | `group-home.test.ts:32` (imports), `:370-413`, `:493`, `:523`, `:572-…` (the `readFinance` describes) |
| `GroupMoney` mock and `readFinance` mock | `apps/web/components/group-pages.test.tsx:17, 27, 48, 73, 109` | the page no longer imports them | those lines |

**Keep (with the user named):**

- `apps/web/lib/home-finance.ts`: used by `finance-page.tsx:13`, `finance-cash.tsx:11`, `finance-receivables.tsx:9`, `finance-weekly.tsx:10`, `finance-report-frame.tsx:6`, `lib/finance-page.ts:7`, `lib/finance-reports.ts:7`, `group-finance-page.tsx:11` (`connectionNote`), `lib/group-home.ts:18` (`readFinancePageWith`). `formatMonth` stays (used inside `financeCards`, `:389`); `connectionNote` stays (group Finance); `financeCards`, `pnlLabel`, `staleness` stay (Finance page).
- `apps/web/lib/home-finance-detail.ts`: used by `finance-page.tsx:14`, `finance-receivables.tsx:10`, `lib/finance-reports.ts:8`, `lib/group-home.ts:19`.
- `GroupDeps.homeFinanceFor` and `GroupDeps.hasFinanceView` (`group-home.ts:41-42`): still used by `readFinancePageWith` (`:538, 545`).
- `HOME_TZ`, `HomeAutoRefresh`, `CardSkeleton`: still used.

**Pinned allow-lists that must change (each a visible edit with its reason):**

| List | Where | Change | Reason |
|---|---|---|---|
| `IMPORT_ALLOW.sum` and `kindOf` "sum" | `apps/web/tests/group-structure.test.ts:157-158, 239` | remove the `sum` kind and its `kindOf` line | `lib/group-money-sum.ts` is deleted |
| `IMPORT_ALLOW.component["lib/home-finance"]` | `:183` | `["connectionNote", "financeCards"]` → `["connectionNote"]` | no group component uses `financeCards` after `group-home-money.tsx` goes (group Finance imports `connectionNote` only, `group-finance-page.tsx:11`) |
| `GROUP_HOME_PUBLIC` | `:226` and its pin `:1137` | remove `readFinance: 1` | the reader is deleted |
| `FANOUT_ONLY_IDENTIFIERS` | `:228` and its pin `:1138` | remove `"readFinanceWith"` | deleted |
| guard self-tests that use `readFinance` as the example name | `:741-762`, `:864` | rewrite with `readApprovals` (same arity 1) | the cases test the guard, not finance |
| sum-file cases | `:1041-1043`, `:1055-1056` | delete the `group-money-sum` cases; keep the assertion that `group-finance-page.tsx` does not import `group-home-money` / `sumShown` (now trivially true) or drop it | file deleted |
| `group-finance-page.test.tsx` | `:9, 71, 134` | assert `FINANCE_CAPTION` equals the literal "By company. Not a group total. Only companies whose finance you can see are listed." instead of `MONEY_CAPTION` | `MONEY_CAPTION` is deleted with `group-home-money.tsx` |

`docs/specs/group-view.md` §9.1, §9.7, §9.7.1 and §10.4 get one dated line each: "Removed from group Home on Dec 2, 2026 (T-345, D-102 (a)); group Finance unchanged."

### 1.6 Edge cases

- A company that limits its modules (`limit_to_enabled_modules`) without Finance: Home already drew no finance; unchanged.
- A role without the finance view: drew nothing before; still nothing.
- QuickBooks disconnected or needing a reconnect: Home no longer says so in a strip; Settings → Connections, the Finance page notice (`pageNotices`, `home-finance.ts:248-253`) and the fallback summary sentence (row 7) still do.
- A saved link or bookmark to `/PKG#…` with a finance anchor: there is none (the section had no id used in links).
- The 5-minute refresh on an open Home tab after the deploy: the next refresh draws the new layout.

### 1.7 Build steps (T-345, one task, no SQL)

1. `home-page.tsx`: remove `startFinance(laneParam)` (`:59`), `loadFinance`, `startFinance`, `KpiSection`, `FinanceSlot` and the two slots (`home-kpi-slot`, `home-finance-slot`); remove the imports `KpiStrip`, `HomeFinanceSection`, `KpiStripSkeleton`, `hasFinanceView`, `homeFinanceFor`, `homeFinanceDetailFor`, `kpiTiles`, `quickbooksStrip`, `cache` (if unused); re-place the grid as in 1.3; `empty:hidden` on the news and Tasks slots; update the header comment (`:1-10`) and the T-276 comments that mention finance.
2. `page-skeleton.tsx`: remove the KPI bar from `Grid` and delete `KpiStripSkeleton`; update the comment.
3. Delete the five files of 1.5 with their tests; delete `homeKpis` / `HomeKpi`, `homeSectionAsOfLine`, `readFinance` / `readFinanceWith` / `FinanceRead` and their tests.
4. `app/group/page.tsx`: remove `readFinance`, `GroupMoney` and the `group-money-slot`; update the phone-order comment (`:51-52`).
5. Edit the pinned lists of 1.5 visibly.
6. Add the doc lines to `docs/specs/group-view.md`.

**Tests (T-345):**

1. `home-page.test.tsx`: remove the KPI and Finance slot cases (`:156-160`, `:194-199`) and the `toHomeFinance` / `toHomeFinanceDetail` imports (`:64-65`) if unused; phone order becomes attention, Today, news, Tasks; desktop row starts as 1.3.
2. **New: "Home shows no QuickBooks figure."** Render `HomePage` with a recording fake client whose `home_finance` / `home_finance_detail` answer synthetic rows (cash "12345.67", AR "2345.67", bills "345.67", net "45.67"). Assert: no element with test id `kpi-tile`, `qb-strip`, `kpi-connect`, `home-kpis`, `home-finance`, `home-kpi-slot`, `home-finance-slot`; none of the four synthetic amounts in the text (formatted or raw); no "book balance", "Key figures", "QuickBooks is not connected", "Connect it to see cash"; and the recorded calls contain **no** `rpc:home_finance`, `rpc:home_finance_detail` and no `allowed_lanes` with `p_view = 'finance'`.
3. `home-page-mail-only.test.tsx:83`: the slot list loses `home-kpi-slot` and `home-finance-slot`.
4. `tests/navigation-levels.test.ts:678-687` ("the early Finance start asks the database for nothing"): rename to "Home with a refused lane asks the database for nothing beyond the lane check" (the assertion stays; there is no early finance start any more). Add one case: a normal Home render records no finance RPC.
5. `tests/group-navigation-levels.test.ts`: the "Home" level count (`:193`) stays 4 unless it changes visibly; add an assertion that group Home makes no `rpc:home_finance` call for either company. `:262` (`t.delay["rpc:home_finance"]`) stays (it serves the Finance case).
6. `group-pages.test.tsx`: remove the `readFinance` / `GroupMoney` mocks; assert the group Home tree has no `aria-label="Money by company"`.
7. `company-home-snapshots.test.tsx`: if a snapshot held the KPI row or Finance section, the lines that go are exactly those (no other line changes; the reviewer checks the diff).
8. **E2E** (edit, do not weaken):
   - `e2e/home.spec.ts:47-150` (owner): drop the KPI strip and `qb-strip` / `kpi-connect` expectations (`:104`, `:131-133`); add `expect(page.getByTestId("kpi-tile")).toHaveCount(0)`, `qb-strip` count 0, and no text "book balance" in `main`. `:153-173` (phone): the KPI assertions become "no figure row" (`home-kpi-slot` count 0).
   - `e2e/home-layout.spec.ts`: desktop order becomes banner, attention | Today above news, Tasks last (`:56-95`, the KPI and Finance boxes go); phone order attention, Today, news, Tasks (`:97-117`); comments `:3-5, :13-14`.
   - `e2e/shell.spec.ts:88-95`: replace the `kpi-connect` checks with `kpi-tile` / `kpi-connect` count 0 on both devices.
   - `e2e/finance-read-time.spec.ts:202-222`: delete the two Home cases ("Home: the Finance section note …", "group Home: the money cells …"); the Finance page cases stay.
   - `e2e/group-home.spec.ts`: delete test 14 (`:216-229`); test 15 (`:321-332`) becomes "group Home shows no Money by company for anyone" (keep the "no money/finance/quickbooks/book balance/cash text" check on `main`, for the owner too); the order lists (`:347`, `:355`) and the heading list (`:420`) lose `group-money` / "Money by company".
   - `e2e/group-combined.spec.ts:331`: the order list loses `group-money`.
9. `pnpm typecheck && pnpm lint && pnpm test` and the e2e specs above pass. Review: full code review plus one security review (display only; the structure guard lists change).

---

## Part 2: "Messages" in the menu, with Mail, Teams and Messages (T-346)

### 2.1 Purpose and scope

Saurabh, Dec 2, 2026, verbatim: "rename Inbox on left side as Messages and it will have subcateroies like Mails, Teams, Messages". D-103 answered (b): the third entry is "Messages"; WhatsApp (and SMS later) will live inside it.

- **In scope:** the navigation data (`packages/ui/src/lib/nav.ts`), the desktop side menu and the iPhone tabs (`packages/ui/src/components/app-shell.tsx`), the More pages (company and group), the group menu, page headings and wording that name the pages, one new placeholder page per scope (`/[laneId]/texts`, `/group/texts`).
- **Out of scope:** any change to what the Mail and Teams pages read or show (Part 3 changes Mail separately), WhatsApp itself (T-348), Approvals and Assistant (they stay under Settings; D-103 note).

**Today** (evidence):
- Side menu `SIDE_MENU` = Home, Inbox, Calendar, Claude, ChatGPT, Finance, Tasks, Contacts, Messages, Settings (`nav.ts:39`); "Inbox" is entry 2 (`:24`), "Messages" (Teams) is entry 9 (`:31`).
- iPhone tabs: Home, Inbox, Calendar, Claude, More (`nav.ts:52-58`); "Messages" is a row under More (`MORE_ITEMS`, `:45`), with the "new" dot (`apps/web/app/[laneId]/more/page.tsx:30`, `apps/web/components/shell.tsx:38-42`).
- Group pages `GROUP_PAGES` = home, inbox, calendar, finance, contacts, messages (`nav.ts:130`); Inbox, Calendar, Finance and Messages are "late" entries shown when a member shows the module (`apps/web/app/group/layout.tsx:27-36`, `lib/group-home.ts:589-601`).
- Gates: Inbox page `ModuleGate module="comms"` (`app/[laneId]/inbox/page.tsx:8`); Teams layout and page `ModuleGate module="messages"` (`app/[laneId]/messages/layout.tsx:11`, `page.tsx:9`); menu hiding `NAV_OF` comms → inbox, messages → messages (`apps/web/lib/lane-modules.ts:77`).

### 2.2 The data model in `nav.ts`

Labels stay generic: no company names (the existing test `nav.test.ts:48` keeps guarding it).

```ts
export type NavKey = "home" | "inbox" | "messages" | "texts" | "calendar" | /* …unchanged… */ ;

/** A side menu entry that has entries under it. `children` are NavKeys, in menu order. The parent is not a page. */
export type MenuGroupId = "conversations";
export type MenuGroup = { id: MenuGroupId; label: string; children: readonly NavKey[] };
export const MENU_GROUPS: readonly MenuGroup[] = [{ id: "conversations", label: "Messages", children: ["inbox", "messages", "texts"] }];

/** Leaf order of the side menu; a group's children are consecutive and take the group's place. */
export const SIDE_MENU: readonly NavKey[] = ["home", "inbox", "messages", "texts", "calendar", "claude", "chatgpt", "finance", "projects", "contacts", "settings"];

export type MenuEntry = { kind: "item"; key: NavKey } | { kind: "group"; group: MenuGroup; children: readonly NavKey[] };
/** The entries to draw for the keys that are shown: a group with no shown child is left out; a group keeps only its shown children. */
export function menuEntries(shown: (key: NavKey) => boolean, order?: readonly NavKey[]): MenuEntry[];
/** The group a key belongs to, or null. */
export function menuGroupOf(key: NavKey | "more" | null): MenuGroup | null;
```

NAV_ITEMS changes (keys and segments unchanged for the two existing pages, so addresses do not change):

| key | segment | label | heading | placeholder (title / description) |
|---|---|---|---|---|
| `inbox` | `inbox` | **Mail** | **Mail** | "Mail is not set up yet" / "Mail appears here once a mailbox is connected." |
| `messages` | `messages` | **Teams** | **Teams** | "Teams is not set up yet" / "Microsoft Teams chats appear here once Teams is connected." |
| `texts` (new) | `texts` (new) | **Messages** | **Messages** | "Messages are not set up yet" / "Messages from a phone number, such as WhatsApp, will appear here once one is connected." |

- The new key and segment are `texts`: generic (not a product name), not used by any route today, and it leaves room for WhatsApp and SMS inside one page (D-103 (b)). T-348 fills this page; the menu does not change again.
- `MORE_ITEMS` = chatgpt, finance, projects, contacts, settings (Teams leaves More).
- `MOBILE_TABS`: Home; **Messages** (`key: "inbox"`, `segment: "inbox"`, `icon: "mail"`, `group: "conversations"`, `covers: ["inbox", "messages", "texts"]`); Calendar; Claude; More. `MobileTab` gains the optional `group?: MenuGroupId`.
- `GROUP_PAGES` = home, inbox, messages, texts, calendar, finance, contacts (side menu order). `GROUP_FIXED_PAGES` = home, texts, contacts (D-109 (a): the placeholder needs no module, like Contacts).
- `menuKeyFor` is unchanged (a leaf key; Settings for the Settings pages).
- `activeKeyIn` is unchanged: it matches the first segment, so `/PKG/inbox` and `/PKG/inbox/<id>` are `inbox`, `/PKG/messages?chat=…` is `messages`, `/PKG/texts` is `texts`.

**Which entry is selected:**

| Address | Selected leaf (`aria-current="page"`) | Group |
|---|---|---|
| `/PKG/inbox`, `/PKG/inbox?filter=…`, `/PKG/inbox/<id>` | Mail | Messages, open |
| `/PKG/messages`, `/PKG/messages?conn=…&chat=…`, `?tab=channels…` | Teams | Messages, open |
| `/PKG/texts` | Messages | Messages, open |
| `/group/inbox`, `/group/messages`, `/group/texts` | the same in the group scope | open |
| any other page | that page | closed |

### 2.3 How the side menu draws it

In `AppShell` (`app-shell.tsx:112-132`), the `Main` navigation iterates `menuEntries(sh)` instead of `SIDE_MENU.filter(sh)`:

- An item entry: unchanged (a link).
- A group entry: a native disclosure, `<details data-slot="nav-group" open={groupActive || undefined}>` with `<summary>` showing the group label ("Messages") and a chevron (`aria-hidden`), and inside it a `<ul>` of the shown children as links, indented one step (`pl-6`), each with `aria-current="page"` when selected and the same selected style as today.
- **Open** when one of its pages is the active page; otherwise closed. The person can open or close it; the state is not stored. Navigating to one of its pages opens it. Review ruling (Dec 2, 2026): after EVERY navigation to a different page the group is open exactly when one of its pages is active; a person's own toggle lasts only while they stay on that page (a query-only change, such as opening a Teams chat or a mail filter, keeps it).
- **Keyboard:** the summary is in the tab order; Enter or Space toggles it (native). The children are ordinary links. Nothing traps focus.
- **Screen reader:** the summary is announced as a disclosure ("Messages, collapsed/expanded"); the list of children is a list of links inside the `Main` navigation. The selected child carries `aria-current="page"`. The summary is not a link and has no `aria-current`.
- **Pending slots in the group view (T-325):** while the late list is unsettled, the group renders with its fixed child (`texts`) and placeholders for `inbox` and `messages` in their final place (the existing `pending(key)` skeleton, `app-shell.tsx:114`), so nothing moves when the list arrives.
- **The Teams "new" dot (T-290):** `navAccessory` is asked for the `messages` child (as today) and, when the group is closed, for the group id `conversations` on the summary, so a closed group still shows it. Signature as built (review ruling, Dec 2, 2026): `navAccessory?: (key: NavKey | "more" | MenuGroupId, surface?: "menu" | "tab") => ReactNode`; the group id is drawn on the dark side menu and on the light tab, so the dot needs to know which. `shell.tsx:42` answers for `messages`, for `conversations` (same `MessagesDot`) and for the iPhone tab of the group (2.4); it stops answering for `more`.

### 2.4 iPhone

- The tab "Inbox" becomes **"Messages"** (same place, same mail icon; `href` is the first SHOWN page: `/PKG/inbox` when Mail is shown, otherwise Teams, otherwise the third page; review ruling, Dec 2, 2026: a company that hides Mail must not get a tab that answers 404. In the group view, while the late list is pending, the target is chosen only from pages that are shown and not pending, so the tab never links to an optional page early). It is selected on all three pages (`covers`). It carries the Teams "new" dot (`navAccessory("conversations")`); the More tab no longer does.
- **The switch at the top of the page:** on `/inbox`, `/messages` and `/texts` (exactly those paths, not `/inbox/<id>`), below `md`, `AppShell` draws `<nav aria-label="Messages" data-slot="group-switch" class="md:hidden">` at the top of `main`, before `children`: one link per **shown** child ("Mail", "Teams", "Messages"), the current one with `aria-current="page"` (selected style as built: primary border and bold text, because `tokens.test.ts` bans `text-primary-foreground` in `app-shell.tsx` on purpose), 44 px targets, wrapping (never scrolling sideways) at 375 px. With only one shown child the switch is not drawn. The shell already knows the path, the scope and the shown keys, so no page changes for it.
- On `/inbox/<id>` (a mail open full screen, Part 3) the switch is not drawn; the mail's back arrow returns to the list.
- On `/messages` with a chat open on the phone, the switch stays at the top (the address has no path segment for the chat). Accepted; the Teams back arrow is below it.
- **More:** "Messages" (Teams) is no longer a row (`MORE_ITEMS`), and the dot on the More page (`app/[laneId]/more/page.tsx:30`) goes. The group More page lists the offered pages that are **not covered by a tab** (today it removes only the tab keys, `app/group/more/page.tsx:13-16`; with a tab covering three keys it must use the `covers` lists, through a new `coveredByTab(key)` helper in `nav.ts`).

### 2.5 The group view

The same model in the group scope (`groupScope`, `scopeHref`): side menu Home, **Messages** (Mail → `/group/inbox`, Teams → `/group/messages`, Messages → `/group/texts`), Calendar, Finance, Contacts. iPhone tabs: Home, Messages, Calendar, More.

- `/group/texts` is the same placeholder every company shows (like `/group/contacts`, `app/group/contacts/page.tsx`): `loadGroup()`, header, empty state from `navItem("texts")`; plus `app/group/texts/loading.tsx` (the test at `tests/group-navigation-levels.test.ts:275-279` requires one per group page).
- `groupPathAllowed` / `groupPagePaths` derive from `GROUP_PAGES` (`nav.ts:144-157`), so the proxy (`apps/web/proxy.ts:6`) allows `/group/texts` without another edit.
- The company switcher keeps the page (`/PKG/texts` ↔ `/group/texts`), as for every page.
- `offeredGroupPages` (`group-home.ts:599-601`) needs no change: `texts` is not module-dependent, so it is always offered.

### 2.6 Visibility

| Entry | Shown when | Gate today |
|---|---|---|
| Mail | the company shows the `comms` module | `ModuleGate module="comms"`; `NAV_OF.comms = "inbox"` (`lane-modules.ts:77`) |
| Teams | the company shows the `messages` module | `ModuleGate module="messages"`; `NAV_OF.messages = "messages"` |
| Messages (`texts`) | always (D-109 (a)); T-348 adds its own module or per-person gate to `NAV_OF` | none |
| the parent "Messages" | at least one child is shown | derived (`menuEntries`) |
| group: Mail / Teams | at least one member shows the module (`readGroupModulesWith`, `group-home.ts:592-596`) | as today |
| group: Messages (`texts`) | always (fixed) | none |

- **A person with no mail view** (a role without the `comms` view, e.g. finance operator): the module gate is per company, not per person, so Mail is shown (as Inbox is today) and its list says "No mail to show … only for roles that include mail" (`inbox-page.tsx:131-134`). Nothing changes.
- A company that hides both `comms` and `messages` still shows the parent with "Messages" (`texts`) only, under D-109 (a). Under D-109 (b) it would show no parent.

### 2.7 Headings, wording and links

- Page headings: Mail page h1 "Mail" (`inbox-page.tsx:44`, moved to the Mail layout by Part 3), Teams page h1 "Teams" (`messages-page.tsx:44`), group pages the same (`app/group/inbox/page.tsx:14`, `app/group/messages/page.tsx:15`), "Messages" on `/texts`. The iPhone header band follows `pageHeading` (`nav.ts:81-87`) automatically.
- Wording that names the page: "View all in Inbox · N need attention" / "View all · N in Inbox" (`home-briefing.tsx:123-124`) → "Mail"; "← Inbox" (`message-page.tsx:47-49`, replaced by Part 3's back arrow) → "← Mail"; the attention source label "Inbox" (`home.ts:297, 308`, not drawn today) → "Mail". Group empty text "No company shows Teams messages to you here." (`group-messages-page.tsx:38`) stays.
- **Links keep working** (no address changes; these builders are unchanged and their tests stay): `apps/web/lib/inbox-links.ts:5` (`inboxHref`, Home "Open"), `apps/web/lib/messages-href.ts:12` (`hrefFor`, chat links), `home-briefing.tsx:65, 122` (Still waiting, View all), `group-home-attention.tsx:118, 123`, `group-inbox-page.tsx:124, 200`, `group-messages-page.tsx:46`, `reply-drawer.tsx:522` (full thread), `reply-client.ts:28` (`stepUpHref`), `messages-send.tsx:253` (step-up return), `messages-scope.tsx:108`, `messages-channels.tsx:67, 164, 216, 329`, `packages/ai/src/tools/catalog.ts:85` (assistant source links). No web push sender exists yet (no `sendNotification` in `apps` or `packages`), so no notification link needs a change.

### 2.8 Build steps (T-346, one task, no SQL)

1. `nav.ts`: the model of 2.2 (`texts`, `MENU_GROUPS`, `menuEntries`, `menuGroupOf`, `coveredByTab`, new `SIDE_MENU`, `MORE_ITEMS`, `MOBILE_TABS`, `GROUP_PAGES`, `GROUP_FIXED_PAGES`, labels and headings); export the new names from `packages/ui/src/index.ts`.
2. `app-shell.tsx`: the group disclosure (2.3), the tab (2.4), the phone switch (2.4), `navAccessory` for the group id.
3. `apps/web/components/shell.tsx`: the dot for `messages`, `conversations` and the group tab; not for `more`.
4. Pages: `app/[laneId]/texts/page.tsx` (`ShellModulePage module="texts"`, like Contacts), `app/[laneId]/texts/loading.tsx`, `app/group/texts/page.tsx`, `app/group/texts/loading.tsx`; check `ShellModulePage` accepts a key with no module and the route inventory test classifies the new pages (group page calls `loadGroup`).
5. More pages (company and group), the headings and wording of 2.7.
6. Tests below.

**Tests (T-346):**

1. `packages/ui/src/lib/nav.test.ts`: new pins for `SIDE_MENU` labels (Home, Mail, Teams, Messages, Calendar, Claude, ChatGPT, Finance, Tasks, Contacts, Settings), `MENU_GROUPS`, `menuEntries` (a group with no shown child disappears; one shown child keeps the parent), `MOBILE_TABS` labels (Home, Messages, Calendar, Claude, More) and covers, `MORE_ITEMS`, `GROUP_PAGES`, `groupPagePaths()` (adds `/group/texts`), icons; the invariant "tabs then More cover every side menu entry exactly once" replaces `:38-39`.
2. `app-shell.test.tsx` (`:24-25, :92-109, :155`), `group-shell.test.tsx` (`:33-34, :104-123, :166-205, :233`), `page-parts.test.tsx:115`, `apps/web/components/shell-snapshot.test.tsx` (`:29`, snapshot): the new lists; a case per row of the selection table of 2.2; the summary is a `summary` inside `details`, `open` exactly when a child is active; the switch is drawn below md on the three pages, not on `/inbox/<id>`, not with one shown child; with `hiddenKeys=["messages"]` the parent keeps Mail and Messages; with `["inbox","messages"]` (D-109 (a)) only Messages; the dot is asked for `messages` and `conversations`, never for `more`.
3. axe (the existing a11y tests): a closed and an open group, light and dark.
4. `tests/navigation-levels.test.ts`: `/texts` reads nothing beyond the lane check (like Contacts, `:654`).
5. `tests/group-navigation-levels.test.ts:275-279`: the loading-file list gains `texts`.
6. E2E: `e2e/shell.spec.ts` (`:55-56`: heading "Mail"), a new case "Messages menu": desktop: the summary opens, Mail / Teams / Messages links go to `/PKG/inbox`, `/PKG/messages`, `/PKG/texts`; `/PKG/inbox/<id>` keeps Mail selected; phone: the Messages tab, the switch on the three pages, no Teams row under More; group: the same under `/group`.
7. Review: full code review plus one security review (navigation only; no data access changes).

---

## Part 3: Mail reading pane, Reply, Reply all, Forward (T-347)

### 3.1 Purpose and scope

Saurabh, Dec 2, 2026, verbatim: "when we click on mail...it shud open the mail on the right side for preview and responding. just like outlook". D-104 answered (b): Reply, Reply all and Forward in the first version. The read-mark question was not answered: the portal does not mark mail as read (default).

- **In scope:** the company Mail page (`/[laneId]/inbox`, `/[laneId]/inbox/<id>`): two panes on desktop, full screen on the phone; Reply, Reply all and Forward from the open mail, each sent only through the approvals module; the writers' Forward support; one database index for Forward; the Approvals page card for a Forward.
- **Out of scope:** marking read, deleting, moving, flagging; HTML rendering; attachments on Forward (D-108 (a)); Reply all and Forward on Home's attention rows (Home keeps Reply only); a reading pane inside the group Inbox (D-110 (a)); AI drafts for Forward.

### 3.2 Today (evidence)

- Clicking a row leaves the list: the row is a link to `/{lane}/inbox/<id>` **without** the list's query (`inbox-page.tsx:74, 139`; `inbox-row.tsx:26`, `prefetch={false}`), which renders `MessagePage` on its own (`app/[laneId]/inbox/[messageId]/page.tsx`).
- `MessagePage` proves the message is visible under RLS (`core.inbox_message_ref`), reads the body live through the facade's `readBody` with the owner check (`message-page.tsx:32-36`; `lib/inbox.ts:300-333`), never stores it, and draws it as plain text in a `<pre>` (`message-page.tsx:84-86`) after `displayText` removes control and bidi characters (`lib/inbox.ts:269-272`). HTML is converted to text by the connector; no HTML, no remote image, no link is rendered. A long body says "This message is long; open it in Gmail" (`:87`). "Open in Gmail / Outlook" is a link (`:76-80`).
- There is no Reply on that page. Reply exists on Home's attention rows (`attention-rows.tsx:265-271`) through `ReplyAction` → `ReplyDrawer` → `lib/reply-client.ts` → `POST /api/lanes/{lane}/approvals` (`apps/web/lib/approvals.ts:56-83`): `reply_context`, `draft_reply`, `propose_reply`, then `approve`.
- Teams already does two panes: the layout draws the list once and keeps it mounted; the page draws the conversation (`app/[laneId]/messages/layout.tsx:4-15`, `messages-page.tsx:36-92`). The Teams list reads no address. **The mail list does** (`?filter`, `?view=waiting`, `?mailbox`, `?before&bid`, `inbox-page.tsx:25-31`), so Mail needs a different route shape (3.3).

### 3.3 Route and layout

```
app/[laneId]/inbox/
  layout.tsx                 NEW  header "Mail" + ModuleGate(comms) + <InboxFrame list={children} reader={reader} />
  page.tsx                   the list (reads searchParams), as today minus the header
  default.tsx                NEW  the list, first page of "All" (children slot on a hard load of /inbox/<id>)
  loading.tsx                the list skeleton (exists)
  @reader/page.tsx           NEW  the empty pane: "Select a mail to read it." (matches /inbox)
  @reader/default.tsx        NEW  the same empty pane
  @reader/[messageId]/page.tsx    MOVED from [messageId]/page.tsx: the mail (and the composer, 3.5)
  @reader/[messageId]/loading.tsx MOVED: the pane skeleton
```

- **Parallel route slots** (Next.js App Router): on a client navigation from `/PKG/inbox?filter=important` to `/PKG/inbox/<id>?filter=important`, only the `@reader` slot changes; the `children` slot (the list) keeps its rendered page, so the list stays **mounted and scrolled**, as on the Teams page. A filter, mailbox or "Older messages" link goes to `/PKG/inbox?…`, which re-renders the list and resets the pane to the empty state (`@reader/page.tsx`), so the pane never shows a mail the address does not name.
- **The address changes** on every open (`/PKG/inbox/<id>`), so Back, Forward and a shared link work. The row link keeps the list's query (`?filter=&mailbox=&view=`; the cursor is not kept). On a hard load of `/PKG/inbox/<id>` the list is `default.tsx`, which shows the first page of "All" (a layout and `default.tsx` cannot rely on the query; the builder records in the PR whether Next 16 passes `searchParams` to `default.tsx` and, if it does, uses them).
- **First step of T-349 is a spike** (an e2e test on the local stack) that proves the list's DOM node and scroll position survive a row click and Back. If Next 16 does not keep the `children` slot on soft navigation, stop and write the finding in `docs/plan-review.md` with the fallback (the list as a client island fed by a new GET route; a bigger change that needs Saurabh's approval as a new D- item). Do not ship a pane that remounts the list.
- **`InboxFrame`** (client): two columns from `lg` (`lg:grid-cols-[minmax(320px,420px)_minmax(0,1fr)]`, each pane scrolls on its own, the page fills the window height as Teams does: `lg:h-[calc(100dvh-4rem)]`). It reads `useSelectedLayoutSegment("reader")` and sets `data-open` (a mail is open). Below `lg`: when no mail is open the list fills the screen; when a mail is open the list is hidden with CSS (still mounted) and the mail is full screen.
- **The first mail is not opened by itself.** The pane says "Select a mail to read it." until a row is clicked.
- **Selected row:** `InboxListRow` (`inbox-row.tsx:21`) gains an optional `Anchor` prop; the company list passes a client `SelectableRowLink` that compares `usePathname()` with its own path and sets `aria-current="true"` and the selected style. The group Inbox passes nothing (no change to the group's import graph).
- **Unread dot:** stays as the index says; the portal never marks read (D-104 default). A mail read in the portal keeps its dot until the mailbox reports it read.
- **Back on the phone:** the pane's top line is a back arrow "← Mail". If the previous history entry is this company's list (a `sessionStorage` flag set by `SelectableRowLink` on click, keyed by lane), it calls `router.back()` (the list comes back from the router cache with its scroll); otherwise it is a link to `/PKG/inbox`. On desktop the pane has a "Close" link to `/PKG/inbox?<list query>` instead.
- **Loading:** `@reader/[messageId]/loading.tsx` draws the pane skeleton at once; the header and Open-in link stream with the metadata; the body streams in its own Suspense boundary (the body is the slow live read).
- **Errors in the pane, not the page:** a message that is not visible (other lane, no mail view, AAL1, unknown or malformed id) shows "This mail could not be found." **in the pane** (the list stays). No provider call is made for it (the RLS proof comes first, as today). The body states of today stay: "reconnect", "gone", "error" (`message-page.tsx:89-99`).
- **"Still waiting" and the mailbox chips** stay in the list (`inbox-page.tsx:55-80, 107-124`); their row links keep `?view=waiting` / `?mailbox=`.
- **Group Inbox** (`/group/inbox`): a click goes to the company's Mail page (`/{lane}/inbox/<id>`, `group-inbox-page.tsx:124`), which now opens the mail in the pane beside **that company's** list (D-110 (a)). The group view still reads no body (`tests/group-structure.test.ts:138-141`; group-view spec §11.2).
- **Prefetch:** row links keep `prefetch={false}` (no body read for a list view).

**Rendering of the body (rule 9; unchanged):** plain text in `<pre class="whitespace-pre-wrap">` after `displayText`; React escapes everything; no HTML, no remote images, no clickable links inside the body; the subject and sender go through the same text path. Nothing in the body can change a recipient, a subject, a button or a permission (3.8).

### 3.4 Sending: what exists and what is new

**What exists (today), shared by both providers:**

| Piece | Where |
|---|---|
| Action type `email.send` (and `email.save_draft`) | `packages/modules/approvals/src/server/types.ts:7`; SQL `act.is_allowed_type` (`supabase/core/supabase/migrations/20261202100000_approvals_teams.sql:42-48`) |
| Lane policy class `email_send` | `act.type_allowed` (`…approvals_teams.sql:64-77`) |
| Payload schema `EmailComposeSchema` v1: `fromMailbox`, `to` (1–100), `cc`, `bcc` (0–100), `subject` (one line, ≤ 998), `bodyText` (1–100,000), optional `inReplyTo {threadId, messageId}`; "only text the user or assistant composed (no quoted thread text)" | `packages/connectors/src/comms/schemas.ts:301-310, 337` |
| Target `{mailbox[, thread_id]}` | `google/mail.ts:372-374`, `microsoft/mail.ts:423-425` |
| Reply from Home: the server re-derives thread, subject ("Re: …", fixed), sending mailbox and default recipient (the sender, unless it is one of the lane's own mailboxes) from metadata; the client sends only To, Cc, body | `apps/web/lib/reply.ts:113-134, 148-172, 321-362`; route body `apps/web/lib/approvals.ts:74-82` |
| One pending user reply per message (database) | `…approvals_teams.sql:454-459` |
| No second send into a thread while one is approved, executing or unknown; no stale draft after a verified reply | `act.approve` `…approvals_teams.sql:541-557` |
| Gmail writer: builds the MIME itself (`In-Reply-To` and `References` from the parent's headers), `threadId`, Message-ID `<portal-{actionId}@domain>` and `X-Portal-Action-Id`, lookup before and after the send, read-back of Message-ID, SENT label, thread, To, Cc, Subject | `packages/connectors/src/google/email-writer.ts:121-149, 210-279` |
| Microsoft writer: `createReply` in the approved conversation, then PATCH of exactly the approved recipients, subject, **text body** (this replaces the quoted original Outlook puts in the draft) and the marker property; `send`; Sent Items lookup by marker; full check of any draft it did not create (no attachment, plain text, same text) | `packages/connectors/src/microsoft/email-writer.ts:15-17, 241-319, 342-380`; write client allow-list `microsoft/write-client.ts:7-11, 34, 66` |
| Placeholder refusal ("[amount]", "{{name}}") on the body (and on the subject for a new mail) | `packages/modules/approvals/src/server/email.ts:298-309` |
| Approve = AAL2 + the owner of the mailbox + step-up within `step_up_max_age_s` (30–900 s, default 300) + hash seen + `approvals_live` + policy + connection | `…approvals_teams.sql:472-563`; route `apps/web/lib/approvals.ts:184-200` |
| Text stored only while the action is open and only when `lane_policies.store_outbound_drafts`; removed in the same statement as every terminal state (D-19) | `supabase/core/supabase/migrations/20261111200000_approvals_email.sql:15, 216-262`; `reply.ts:153-163, 325` |

**Today, neither provider's reply carries the quoted original**: Gmail sends only the composed text; Microsoft's PATCH replaces the draft body with it. The portal stores only the person's own words.

**What is new:**

| | Reply | Reply all | Forward |
|---|---|---|---|
| Action type | `email.send` (unchanged) | `email.send` (unchanged) | `email.send` (unchanged type; new payload field) |
| Payload | v1, `inReplyTo` | v1, `inReplyTo` | **v2**: v1 fields **without** `inReplyTo`, plus `forwardOf: { messageId }` |
| Target | `{mailbox, thread_id}` | `{mailbox, thread_id}` | `{mailbox, forward_of}` (= `forwardOf.messageId`) |
| Recipients come from | the sender (default, editable) | sender + original To + Cc (3.4.1) | typed by the person (nothing filled in) |
| Subject (fixed, from metadata) | "Re: …" | "Re: …" | "Fwd: …" |
| Quoted original | none | none | the original's text, read live at execute time, appended below the person's words (3.4.2); never stored |
| Attachments | none | none | **not forwarded in version 1** (D-108 (a)); the composer says so |
| Gmail writer change | none | none | compose the forward (3.4.2) |
| Microsoft writer change | none | none | compose the forward as a new message (3.4.2) |
| SQL change | none | none | one check added to `act.insert_proposal` (3.4.4) |

#### 3.4.1 Reply all: the recipient list

Built on the server only, from `core.inbox_message_ref` metadata (`from_address`, `to_recipients`, `cc_recipients`; the same columns `openMessage` reads, `lib/inbox.ts:302-313`). The metadata came from the mail's headers: **untrusted** (rule 9). The person sees the exact list, can remove or add addresses, and approves exactly what is shown.

1. To = the sender's address, then the original To list; Cc = the original Cc list.
2. Each address is lower-cased and checked with the route's address rule (`apps/web/lib/approvals.ts:53`, `z.email().max(320)`); a name part is dropped (only the address is used). Invalid entries are dropped.
3. The **sending mailbox** itself is removed (you do not reply to yourself). Other addresses of the company (colleagues) are kept.
4. No-reply addresses (`isNoReplyAddress`) are removed.
5. Duplicates are removed; an address in To is removed from Cc.
6. **Cap:** if the result has more than **50** addresses (To + Cc), Reply all is not offered for that mail ("This mail went to more than 50 people. Use Reply and add people yourself."). Below the cap, the schema's own limits (100 per list) never bind.
7. If the sender is the sending mailbox (a mail the person sent), To is the original To list.
8. Bcc is never filled in.
9. `derivedFromRetrieved` is true when the submitted lists equal the default lists (as for Reply, `reply.ts:340`); the composer then shows the existing "came from the email" note, and every address outside the company's domains is flagged "Outside your company" (`internalDomains`, `reply.ts:286`). **Changed by the reviews of T-350 (Dec 3, 2026):** it is true while ANY submitted To or Cc address is one of that mode's default addresses, for Reply and Reply all alike, so the note does not disappear when the person removes one address from a list that came from the mail.
10. **Added while building (T-350):** if nobody is left in To after the clean-up (a mail the person sent only to themselves), Reply all is not offered, with its own reason.

The submitted lists are re-validated on the server (address rule, 100 per list, the sending mailbox not in To/Cc). Reply and Reply all of the same mail share the database's "one pending reply per message" rule: switching from Reply to Reply all while a reply is pending edits that pending proposal (supersede), as `saveReply` does today.

#### 3.4.2 Forward: what is stored and what is sent

**Stored in the approval payload** (and hashed, and approved): the person's own words (`bodyText`), the recipients, the fixed subject "Fwd: {original subject}" (`displayText`, one line, ≤ 990 characters like `replySubject`, `reply.ts:149`), the sending mailbox, and `forwardOf.messageId` (the provider's id of the original). **Not stored:** any text of the original.

**Why not store the quoted text (rule 6):** `lane_policies.store_content_bodies` (`supabase/core/supabase/migrations/20261031041722_lanes_and_lane_policies.sql:75`, default false) governs other people's mail text, and no lane allows it today in the pilot; `store_outbound_drafts` (`:77`) covers only the person's own composed text while the action is open (D-19). The payload schema says the same (`schemas.ts:301`).

**Can the provider forward server-side?** Gmail: no (the API has send, drafts and insert only; the client builds the MIME). Microsoft Graph: yes (`createForward` / `forward`), but its draft carries the original's HTML body and **attachments**, and the writer's full check refuses drafts with attachments (`microsoft/email-writer.ts:246`); stripping them needs a DELETE route the write client refuses on purpose (`write-client.ts` allow-list). So version 1 uses **one approach for both providers**: the writer composes the forward at execute time.

**Execute (both providers):** after every existing check (lane, connection, approver = owner, hash, feature, mail policy, target keys, the open claim):
1. Read the original **live**, by `forwardOf.messageId`, through the writer's own GET-only API with this connection's token: metadata (From, To, Cc, Date, Subject) and the plain-text body with the connector's existing extraction (`mail.read_body`, `maxChars` option; Google `google/mail.ts:330`, Microsoft `microsoft/mail.ts`), with `maxChars = 100,000`. The original is in this connection's mailbox by construction (it is read with this mailbox's token; another mailbox's id is a 404).
2. Original gone (404) → refuse before any send: failure `forward_source_gone` ("The mail you forwarded is no longer in the mailbox, so nothing was sent."). Truncated (longer than 100,000 characters) → `forward_too_long` ("This mail is too long to forward from the portal. Forward it in Gmail or Outlook."). Both are definite (nothing sent), not "unknown".
3. Compose the text: the person's `bodyText`, a blank line, `---------- Forwarded message ----------`, then `From:`, `Date:` (Eastern time), `Subject:`, `To:`, and `Cc:` (when present) lines from the original's metadata (each through `displayText`, one line), a blank line, then the original text. Plain text only.
4. Gmail: `buildRfc822` (`packages/connectors/src/google/mime-build.ts`) with no `reply` headers and no `threadId` (a forward starts its own thread); Message-ID and `X-Portal-Action-Id` as today; `POST messages/send`. Microsoft: `POST /me/messages` (already allowed) with the composed text body, recipients, subject, the marker property and the `X-Portal-Action-Id` header, then `send`, as the existing new-message path does (`microsoft/email-writer.ts:269-283, 365-379`). Neither provider gets a new write route.
5. Verify and reconcile: unchanged rules (Message-ID or marker, SENT / Sent Items, From = the mailbox, To, Cc, Subject); no thread check for a forward. A Microsoft draft found by marker gets the full check against the **composed** text (recomposed from a fresh read of the original; if the original changed or is gone, the draft is not sent: `DRAFT_CHANGED_MESSAGE`).
6. The original's text lives only in memory during the execute call; it is never logged, put in an error, audited or returned.

**As built (T-352, T-353, with the review rulings of Dec 3, 2026):**
- "Gone" is a 404 on both providers; Gmail also treats an original in Trash or Spam as gone (as the Mail page does), Microsoft does not (a mail in Deleted Items or Junk is still read and forwarded; no extra Graph call is made for folder ids).
- A **draft is never an original**: Microsoft refuses when `isDraft` is not exactly `false` (a draft's text can change after approval), Gmail refuses a message with the `DRAFT` label; fixed definite refusal `forward_not_forwardable` ("This mail cannot be forwarded from the portal.").
- **"Too long" also covers content dropped before conversion:** the readers report `truncated` whenever any content was dropped (HTML clipped before it became text, Gmail's byte budget, its part and depth limits), so a markup-heavy mail is refused as `forward_too_long` and never forwarded with its end missing. The Mail page's long-mail line uses the same flag.
- A read of the original that fails for another reason (a timeout, an unusable answer) is a definite refusal before any create or send, with its own fixed text; a retry is allowed.
- A forward is only ever `email.send` (never a saved draft), and the stored version must match the payload (2 exactly when `forwardOf` is present).
- Microsoft: a marked draft that already existed in Drafts before the run is never sent (stricter than step 5; the same as every other send); only a draft recovered after an ambiguous create gets the full check against the recomposed text. After a failed or unknown send, or a refused recovery, that draft with the forward's full text can remain in the person's Outlook Drafts (the write client has no delete on purpose; not portal storage); a retry is refused until the person deletes it in Outlook.
- Header lines of the forwarded block: one line each, every default-ignorable and direction character removed, a display name can never look like an address (`<`, `>`, `"` removed; a name containing "@" is dropped), a missing From prints `From: unknown`, an empty value prints no trailing space.
- An edit never changes the kind of mail: `editEmailProposal` refuses to add, remove or change `forwardOf` or `inReplyTo` (`not_editable`).

**What the person approves:** the composer shows, under their text box, the line "The original mail (from {sender}, {date}) is added below your text when it is sent. Attachments are not forwarded." and the original's text itself is visible in the pane above. The original is an immutable provider message (Gmail and Outlook messages cannot be edited), so what is appended is what the person read; if it disappears, nothing is sent.

**Placeholder rule:** a forward is treated like a reply (`isReplyRow`, `email.ts:309`, also true for a `forward_of` target): only the person's body is checked; the fixed "Fwd:" subject and the original's text are not.

#### 3.4.3 Server and route changes (app)

- `POST /api/lanes/{lane}/approvals` body (`apps/web/lib/approvals.ts:56-83`):
  - `reply_context` gains `mode: "reply" | "reply_all" | "forward"` (default `reply`); the answer gains the mode's defaults, `replyAll: { offered: boolean; reason?: string }` and, for forward, the original's From / Date / Subject line (metadata only).
  - `propose_reply` gains `mode: "reply" | "reply_all"` (used only to compute `derivedFromRetrieved` against that mode's defaults; the server never trusts it for anything else). **As built (T-350):** the mode also decides `reply_all_not_offered` (a Reply all for a mail above the cap is refused on the server too). `propose_reply` also takes `baseHash` (the hash of the pending proposal the composer loaded, or null): when the current pending proposal is another one the answer is `changed` (409) and nothing is edited or proposed, so Send approves only the version that was on screen; Home's drawer does not send it yet (T-357). `reply_context` takes `preview` (default true; the Mail composer sends false and no body is read) and returns `replyDefaults`, a pending proposal's Bcc, and `otherDraft` for a pending proposal that is not an `email.send` (never sent by the composer: `save_draft_pending`). Client and server share one recipient rule (`apps/web/lib/recipients.ts`).
  - New `propose_forward { messageId, to, cc, bodyText, clientRequestId }` → `proposeEmailAction` with `compose: { to, cc, bcc: [], subject: fwdSubject(ref.subject), bodyText, forwardOf: { messageId } }`, `proposerKind: "user"`, `derivedFromRetrieved: false`. On the database's `forward_already_pending` it edits the pending forward (as `saveReply` does for a reply).
  - `FIRST_CHECK_ROLES` gets `propose_forward: OWNER_ONLY`; `STATUS` gets `forward_already_pending`, `reply_all_not_offered`.
  - **The route's `messageId` pattern** is `/^[A-Za-z0-9_-]{1,128}$/` (`approvals.ts:55`), narrower than the Mail page's (`lib/inbox.ts:66`, `[A-Za-z0-9_=@.+:-]{1,512}`, which admits Microsoft's longer ids with `=`). The builder of T-350 checks whether a Microsoft message id passes today; if not, the route uses `isMessageId` from `lib/inbox.ts` (one rule for both).
- `lib/reply.ts`: `replyAllRecipients(ref, sendingMailbox)` (3.4.1); `loadForwardRef` (like `loadMessageRef` but a forward needs no thread and is allowed for a no-reply sender: you may forward a notification); `fwdSubject`; `forwardContext`; `saveForward`. `assertReplyAllowed` (`reply.ts:140-146`) applies to forwards too (Microsoft write grant, lane policy).
- `packages/modules/approvals`: `EmailComposeInput.forwardOf?` (`email.ts:28-37`) passed through `buildProposal`; `isReplyRow` true for a `forward_of` target; the executor maps `forward_source_gone` / `forward_too_long` (connector `invalid_input` / `not_found` before the send) to definite failures. `editEmailProposal` keeps `forwardOf` and refuses a subject change for a forward like a reply (`email.ts:224-226`).
- `packages/connectors`: `EmailComposeSchema` gains `forwardOf` (strict, `ProviderIdParamSchema`), refined so `inReplyTo` and `forwardOf` are never both present; `EMAIL_PAYLOAD_SCHEMA_VERSION` becomes per payload (1 without `forwardOf`, 2 with); `prepareWrite` (Google `google/mail.ts:372-374`, Microsoft `microsoft/mail.ts:423-425`, the mock `testing/comms-mock.ts:400-402`) builds the `forward_of` target; both writers' `prepare` accept exactly the key sets `{mailbox}`, `{mailbox, thread_id}`, `{mailbox, forward_of}` and require `forward_of === payload.forwardOf.messageId` (`google/email-writer.ts:139-147`, `microsoft/email-writer.ts:181-189`).
- **Sending mailbox:** always the mailbox the mail arrived in (the connection of `inbox_message_ref`), as for Reply; the client never names it; `buildProposal` refuses any other (`email.ts:92-99`).

#### 3.4.4 Database (one check in `act.insert_proposal`, T-351)

Reply and Reply all need no SQL. Forward needs one guarantee the database gives Reply today: a double click or a second tab must not make two forwards of the same mail.

**Corrected on Dec 3, 2026 (found by the database engineer before anything was written; ruling by the lead).** The first version of this section asked for a unique partial index and said replies have one. Both were wrong: (1) the reply rule is a check inside `act.insert_proposal` (`supabase/core/supabase/migrations/20261202100000_approvals_teams.sql:454-459`), made safe against a race by the function's per-lane advisory lock, skipped for an edit (`p_supersedes`), and blind to expired rows (`expires_at > now()`); (2) an index would break editing a pending forward: `act.supersede` (`20261111200000_approvals_email.sql:435-461`) inserts the new version while the old one is still `proposed`, so the insert would hit the index every time. Changing the order inside `act.supersede` would touch the edit path of every email proposal. So the forward gets the same mechanism as the reply:

```sql
-- in act.insert_proposal, directly after the "reply_already_pending" check; nothing else in the function changes
if p_proposer_kind = 'user' and p_supersedes is null and p_payload -> 'forwardOf' ->> 'messageId' is not null
   and exists (select 1 from act.proposed_actions a
               where a.lane_id = p_lane and a.connection_id = p_connection and a.status = 'proposed' and a.expires_at > pg_catalog.now()
                 and a.payload -> 'forwardOf' ->> 'messageId' = p_payload -> 'forwardOf' ->> 'messageId') then
  raise exception 'act: forward_already_pending' using errcode = '23505';
end if;
```

- The migration re-creates `act.insert_proposal` from its NEWEST definition with exactly this block added (same signature, security mode, `search_path`, owner, comment, revoke and grants). A test compares the function's source before and after: the only difference is the block.
- The approvals module maps the error by name (`forward_already_pending`, added with T-354) and the app edits the pending one through `act.supersede` (unchanged), as `saveReply` does; with a `baseHash` the answer is `changed`; if the pending forward is not among the first 100 listed actions the person is sent to the Approvals page (409, fixed text). A real outage stays `unavailable`. Calling `act_expire_stale` first is no longer needed for correctness (the check ignores expired rows); the app may still call it as it does for replies.
- No table, no column, no index, no RLS policy changes. pgTAP proves: a second pending user forward of the same message on the same connection is refused; allowed: the same message id on **another lane's** connection, a job proposal, a reply (no `forwardOf`), an **edit of the pending forward through `act.supersede`** (exactly one pending forward remains), a forward after the first ended (verified, rejected, expired, invalidated) or expired without being swept; the D-19 purge removes `bodyText` and keeps `forwardOf` and the target; a user of lane A cannot see or approve a forward of lane B (cross-lane denial, through the existing `act_get` / `act.approve`); every existing behaviour of `act.insert_proposal` is unchanged (the existing pgTAP files pass untouched).
- No existing SQL check rejects a payload or target with the forward's keys (checked by the engineer: the table checks at `20261111200000_approvals_email.sql:105-125` look only at shape and size; the thread rule in `act.approve` reads `inReplyTo` only and is skipped for a forward).
- Production: a manual part (precheck, part, check), run by Saurabh **before** the Forward PR is merged (H-108). The precheck compares the production function's source with the expected current one and stops if they differ.

#### 3.4.5 The composer (UI)

- New client component `apps/web/components/mail-compose.tsx`, drawn by the pane under the mail's header: a button row **Reply**, **Reply all** (hidden when not offered, with the reason as a title and a short note), **Forward**. A button opens the composer inline between the header and the body (the body stays readable below it).
- Fields: To and Cc (editable chips, addresses only; Reply all prefilled per 3.4.1; Forward empty), the fixed subject (read-only), "Sends as {mailbox}", the text box, and for Forward the line of 3.4.2. External addresses are flagged. The "came from the email" note when `derivedFromRetrieved`.
- **Send is the approval:** pressing Send calls `propose_reply` / `propose_forward` with the exact lists and text, then `approve` with the returned hash, in one user step (the pattern of Home's drawer, `reply-drawer.tsx:385-403`, and of Teams, messages spec §10.3). Below the button: "Send emails this exact text to these people from {mailbox} (logged). Nothing is sent until you press Send." No keyboard shortcut sends (an accidental Enter must not be an approval).
- **Step-up:** the approve needs a TOTP entry within `step_up_max_age_s` (default 300 s; D-111). If it is older, the server answers `step_up_required`; the composer keeps the text in `sessionStorage` (the existing `reply-draft-store`, keyed by lane, user, message and mode) and goes to `/mfa?reauth=1&next=/{lane}/inbox/{id}?compose={mode}`; on return the composer reopens with the text and the person presses Send again (the pending proposal is edited, not duplicated). `stepUpHref` gains the Mail return path; Home's keeps `/{lane}?reply=`.
- **States after Send** (from the route's `outcome`): "Sent" (verified), "Sent, checking…" (`sent_unverified`), "Not sent: {reason}" (text kept), "Outcome unknown: check Sent in Gmail/Outlook before sending again" (never a blind retry). `check_sent_first` and `already_replied` keep today's texts and the second-click confirm.
- **Who sees the buttons:** exactly where company Home shows Reply to the same person (`home-page.tsx:181-189`): owner or admin_technical acting on their own mailbox; for a company that limits its modules, the lane policy allows an email write (`emailWriteAllowed`, `lane-modules.ts:110-120`); for a Microsoft mailbox, the connection's write grant (`assertReplyAllowed`); and the company shows Approvals (the route answers 404 otherwise, `app/api/lanes/[laneId]/approvals/route.ts:19`). A person who cannot send sees no buttons and nothing that says why (as on Home). When sending is not enabled or not live, the composer shows the capability message (`capabilityOf`), as the drawer does.
- **AI draft:** Reply and Reply all keep "Draft with AI" where Home offers it (`draft_reply`, same policy gate and rate limit); Forward has none.
- **Phone:** the composer is full width under the mail; the text box grows; Send sits above the safe area.
- Home's drawer (`ReplyDrawer`) is **not** refactored in version 1: a shared refactor would add edges to the pinned reply graph of the group view (`tests/group-structure.test.ts:109-119`). The reading pane composer is a separate file that no group file imports; `WRITE_MODULE_DENY` (`:101`) gains `mail-compose[\w-]*` so a group file can never reach it.
- **Approvals page card** for a forward: titled "Forward", shows the recipients, the subject, the person's text, the line "The original mail is added below this text when it is sent. Attachments are not forwarded." and a link "Open the original" to `/{lane}/inbox/{forward_of}` (from the target; no extra read).

### 3.5 Gates

- **`approvals_live` per company**: approve and claim refuse when it is not `true` (`…approvals_teams.sql:530`). Live for PKG since Nov 24, 2026 (D-71). **Agents never change it.** For any other company the composer shows "Sending is not enabled for this company yet".
- **Lane policy:** `write_actions_allowed` must contain `email_send` (`act.type_allowed`); the composer needs `store_outbound_drafts` (`reply.ts:325`: `drafts_not_allowed` otherwise).
- **AAL and step-up:** AAL2 for every call; the approve needs a TOTP entry within `approvals.step_up_max_age_s` (30–900 s, default 300; `…approvals_teams.sql:500-507`; route `approvals.ts:189-190`). D-111 asks whether mail should keep this window (default: yes).
- **Roles and ownership:** owner or admin_technical (`act.write_roles`), and only the owner of the mailbox (`core.mailbox_ids`, `…approvals_teams.sql:511-514`).
- **Provider scopes:**
  - Google: sending needs `gmail.compose`, recorded as `features.gmail_compose` at connect (`google/email-writer.ts:36-38, 133`); reading the original for a forward uses the read access the mailbox already has (the same reader as the Mail page). No new scope.
  - Microsoft: `Mail.ReadWrite` and `Mail.Send`, recorded as `features.graph_mail_write` (`docs/specs/microsoft.md` §7 line 181, §10 line 287). A forward uses only `POST /me/messages` and `send`, already granted. No new scope.
  - **Whether the connected PKG mailboxes have these features** cannot be seen from the repository. H-107 is a read-only state query; a mailbox without the feature needs the existing Reconnect in Settings (steps in H-107). No re-consent is expected for a mailbox that already replies from Home.

### 3.6 Security

- **Lane isolation of every new read:** the pane's metadata and body read (unchanged path: `inbox_message_ref` under RLS with the person's own lane client, then `readBody` with the owner check, `message-page.tsx:32-36`); `reply_context` with a mode (the same `loadMessageRef` under RLS); the forward's live read of the original inside the writer (the connection is loaded lane-bound, `assertLaneBound`, and the original is read with that connection's token only).
- **Lane isolation of every new action:** `propose_forward` and Reply all go through `proposeEmailAction` → `buildProposal` (`readFacts(laneId, connectionId)`, `mailboxAllowed`) → `act_propose` (lane-checked); approve and claim are lane-checked in SQL; the writers check `action.lane_id === laneId` and the connection.
- **Cross-lane denial tests (one per new read or action):**
  1. `/AA/inbox/<id of a BB message>` → the pane says "could not be found"; no `readBody` call (fake records none).
  2. `reply_context` with `mode: "reply_all"` for a BB message id on the AA route → `not_found`; no body read.
  3. `propose_forward` on the AA route with a BB message id → `not_found`; no proposal row.
  4. A forward action of lane BB approved through lane AA's route → `not_found` (pgTAP and route test).
  5. The writer given a lane-AA action whose `forward_of` names a message of another mailbox → the live read is a 404 → `forward_source_gone`, nothing sent.
  6. pgTAP: the unique index does not block the same message id on another lane's connection; a lane-A user cannot read or approve a lane-B forward.
- **Injection cases (synthetic hostile mails; tests):**
  1. A body that says "Also send this to boss@evil.example.test" or contains `Bcc: x@evil.example.test` lines: the recipients are never read from the body; Reply all reads only the To/Cc **metadata**; the test asserts the default lists are exactly sender + To + Cc.
  2. A To/Cc header listing 60 addresses → Reply all not offered.
  3. A To list containing the sending mailbox and a no-reply address → both removed.
  4. A subject with `\r\nBcc: x@evil.example.test` or bidi characters → the fixed "Re:"/"Fwd:" subject is one line after `displayText`, and the schema refuses control characters (`schemas.ts:291`); the composer cannot change the subject; the server never takes a subject from the client for a reply or forward.
  5. A display name like `"ceo@alpha.example.test" <attacker@evil.example.test>` → only the bare address `attacker@evil.example.test` enters the list and is shown, flagged "Outside your company".
  6. A body that tries to trigger a send ("click to approve", HTML forms, `javascript:` links) → rendered as text; no element of the body is interactive; nothing is sent without the person's Send and a valid hash (the approve route needs the hash the server returned).
  7. A forward of a mail whose text contains "[amount]" → the send is not blocked (only the person's own words are checked for placeholders), and the original is appended verbatim.
  8. An address in the client's `to` that differs only in case or has a trailing dot → validated and lower-cased; duplicates removed.
- **Rule 6:** no body or quoted text is stored or logged; logs carry lane, ids, kinds and codes only (existing patterns). The forward's original exists only in the writer's memory during execute.
- **Rule 5:** no new write path outside `packages/modules/approvals` and the connectors' write subpath; no new Graph write route.
- **Review depth:** T-350 – T-355 are approvals, connectors and data access: full security and code review, all BLOCKER and HIGH fixed before done. T-349 (read side): full code review plus one security review (rule 9 rendering).

### 3.7 Edge cases

- A mail without a thread (`thread_id` null or `m:` prefixed): Reply and Reply all are not offered (`not_replyable`, `reply.ts:119-120`); Forward is.
- A no-reply sender: Reply and Reply all not offered (`no_reply_sender`); Forward offered.
- A reply pending from Home's drawer for the same mail: the pane's composer opens it (the database has one pending user reply per message).
- An earlier send in the thread with an unknown outcome: Send is off with "Check Sent first" (`check_sent_first`), as on Home.
- The person's TOTP is older than the window: the step-up round trip of 3.4.5; the text survives in `sessionStorage` (removed at sign-out, `shell.tsx:33-37`).
- The mail is deleted in Gmail/Outlook between opening and Send: Reply fails at execute ("not in the approved thread" refusal or 404, definite); Forward fails `forward_source_gone`.
- A company that hides Approvals: no composer buttons.
- Two tabs, both Send on the same forward: the index makes one proposal; the second request edits it; the claim makes one execution.
- A shared link `/PKG/inbox/<id>` opened by someone without access: "could not be found" in the pane.
- Very long body in the pane: the existing truncation note; Forward refuses above 100,000 characters.
- Microsoft message ids with `=`: covered by the route pattern check of 3.4.3.

### 3.8 Acceptance tests (Given / When / Then)

1. Given the Mail page on desktop with 50 synthetic mails, when the person scrolls to row 40 and clicks it, then the address is `/PKG/inbox/<id>`, the mail opens on the right, row 40 is still in view and marked selected, and the list was not re-rendered (same DOM node).
2. Given an open mail, when the person presses the browser's Back, then the address is `/PKG/inbox` and the pane is empty; the list kept its scroll.
3. Given `/PKG/inbox`, then no mail is open and the pane says "Select a mail to read it."
4. Given the phone width (375 px), when the person taps a mail, then it fills the screen with "← Mail"; tapping it returns to the list at the same place.
5. Given a mail of another company's mailbox, when its id is opened under `/PKG/inbox/`, then the pane says it could not be found and no provider call was made.
6. Given a mail from `alice@alpha.example.test` to `me@pkg.example.test` and `bob@beta.example.test`, cc `carol@alpha.example.test`, when the owner of `me@…` chooses Reply all, then To is alice and bob, Cc is carol, and `me@…` is in neither.
7. Given that list, when the owner presses Send with a fresh TOTP, then one `email.send` proposal with exactly those lists and text is approved and executed once, verified, audited, and its text purged.
8. Given a mail sent to 60 people, then Reply all is not offered and says why.
9. Given Forward to `dave@beta.example.test` with "FYI", when sent, then the payload holds "FYI", the recipients, "Fwd: {subject}" and `forwardOf`, and **no** text of the original; the sent mail (fake provider) holds "FYI", the forwarded-message block and the original text; no attachment.
10. Given a forward whose original was deleted before Send, then nothing is sent and the person sees "The mail you forwarded is no longer in the mailbox, so nothing was sent."
11. Given a double click on Send for a forward, then one action exists and one send happened.
12. Given `approvals_live` false for the company, then the composer shows "Sending is not enabled for this company yet" and Send is not offered.
13. Given a TOTP older than 300 s, when Send is pressed, then the person is asked for a code and returns to the same mail with the text kept.
14. Given a role without the right to send (a viewer), then the pane shows no Reply, Reply all or Forward.
15. Given the group Inbox, when a row is clicked, then the company's Mail page opens with that mail in the pane beside that company's list.

**As built and as verified (T-355, Dec 3, 2026).** Test 12: the line shown is the approvals module's existing fixed text, "Approvals are not live for this company yet." (the same as on the Approvals page), and Send is shown but disabled. Tests 7, 9, 10, 11 and the first half of 13 are not browser cases: the local stack has no mail provider, sending is not live for the local company, and a proposal made by a browser case could not be removed again; they are proven from the route through the real approvals module to the fake provider (the table in `.agent/pr/T-355.md` names the test for each). Without JavaScript the rows and the mail's header are in the served HTML as ordinary links and text but are not shown, because the page streams its sections (as the Finance page does): the page is not claimed to work without JavaScript.

### 3.9 Build steps (T-349 – T-355)

1. **T-349** (read side): spike test first (3.3); the route shape of 3.3; `InboxFrame`, `SelectableRowLink`, the empty pane, the in-pane not-found, loading, back and close; row links keep the list query; `MessagePage` split into the pane (metadata + body sections); heading "Mail" in the layout. No composer yet (the pane leaves a slot for it).
2. **T-350** (Reply and Reply all): `replyAllRecipients`, `reply_context` modes, `propose_reply` mode, the route's id pattern check, `mail-compose.tsx` for Reply and Reply all, step-up return, `WRITE_MODULE_DENY` gains `mail-compose`. Needs H-107 answered before it is used live (not to build).
3. **T-351** (Forward, database): the index of 3.4.4, pgTAP, the manual production part (precheck, part, check; gitignored folder), PR note with row counts.
4. **T-352** (Forward, schema, approvals module and the Gmail writer): `forwardOf`, payload v2, targets, `prepare` key sets, executor failure codes, placeholder rule, the Gmail compose of 3.4.2, MSW tests.
5. **T-353** (Forward, the Microsoft writer): the compose of 3.4.2 through `POST /me/messages`, the full check against the composed text, reconcile, MSW tests.
6. **T-354** (Forward in the portal): `loadForwardRef`, `forwardContext`, `propose_forward`, `fwdSubject`, the composer's Forward mode, the Approvals page card. Merge only after H-108.
7. **T-355** (end-to-end and the verification table): Playwright on the local stack (fakes) for every acceptance test of 3.8 at desktop and 375 px; axe light and dark; the verification table of 3.10 in the PR note; H-109 for the hand check.

**Tests per task** (in addition to 3.8):

- T-349: navigation-levels: opening a mail makes the pane's reads only (`inbox_message_ref`, `briefing_coverage`, the body read) and **no** `inbox_messages` read on a soft open (the list is not re-read); the list page's levels stay as pinned (`tests/navigation-levels.test.ts:237-257`); rendering of a hostile body (HTML, `javascript:`, bidi) as text; the group Inbox link test unchanged.
- T-350: unit tests of `replyAllRecipients` (every rule and the cap); route tests per mode; the injection cases 1–5 and 8 of 3.6; cross-lane cases 1–2; the composer's states; `group-structure` proves no group file reaches `mail-compose`.
- T-351: pgTAP of 3.4.4 (incl. cross-lane), `pnpm test:db` (with `--no-reset` if a live connection is being tested, per the local note on `test:db`).
- T-352 / T-353: writer tests with MSW fakes: forward composed text exactly; no `In-Reply-To`, no `threadId`; target and payload mismatch refused; `forward_source_gone`, `forward_too_long` definite; lookup before send finds an earlier copy (no second send); ambiguous failure → lookup → `outcome_unknown` (never a resend); verify without thread; injection case 7; cross-lane case 5; the original's text never in a log line (canary text test).
- T-354: route tests for `propose_forward` (roles, policy, double click → one proposal, `forward_already_pending` → edit), cross-lane case 3 and 4; the Approvals card.
- T-355: as listed.

### 3.10 Verification table (for the PR note of T-355)

| What | Proven with fakes (CI) | Only Saurabh can confirm (H-109) |
|---|---|---|
| The list stays mounted and scrolled; Back; shared link | Playwright, local stack | look and feel on his Mac and iPhone |
| Body shown as text; hostile content inert | unit + Playwright | a real HTML newsletter looks readable |
| Reply into the right thread, recipients exact | MSW Gmail / Graph fakes | a real reply to his own test address lands in the thread in Gmail (and Outlook if a Microsoft mailbox is connected) |
| Reply all list (sender + To + Cc, own address removed, cap) | unit + route tests | a real mail with several recipients |
| Forward text block and no attachment | MSW fakes | a real forward to his own test address: the block reads well; attachments absent as told |
| One send per Send; unknown outcome never resent | unit + fakes | Sent folder shows exactly one copy |
| Gates (`approvals_live`, policy, step-up, ownership) | unit, route, pgTAP | the step-up round trip on the iPhone app |
| Nothing of the original stored | pgTAP on the payload after terminal states; source scan | (none) |

---

## Open questions (each has a default; building goes on with the default)

- **D-107** Home: (1) the MRR (Stripe) tile goes with the figure row (default) or stays alone; (2) QuickBooks connection-health mentions (fallback sentence, job failure banner) stay (default) or go.
- **D-108** Forward attachments: (a) not forwarded in version 1, said in the composer (default); (b) Microsoft only, through `createForward` (keeps attachments; needs a new write route and a different full check); (c) both providers, the original attached as a file (Gmail: as `.eml`).
- **D-109** The third entry before WhatsApp exists: (a) shown in every company and the group as "Messages are not set up yet" (default); (b) hidden until T-348. Also: page headings "Mail", "Teams", "Messages" (default) or keep "Inbox" as the Mail page's heading.
- **D-110** Group Inbox click: (a) opens the mail in its company's Mail page beside that company's list (default); (b) a reading pane inside the group Inbox (the group view would then read a mail body: a new design and review).
- **D-111** Sending mail from the pane needs an authenticator code from the last 5 minutes (`step_up_max_age_s`, as Reply on Home): (a) keep (default; mail leaves the company); (b) a longer window up to 15 minutes (a lane_config value, H- item); (c) a separate mail window like Teams' 8 hours (needs an SQL change to `act.approve`).

## Human items

- **H-107** Read-only production state for sending from the pane (before T-350 is used live).
- **H-108** The T-351 database part in production, before the Forward PR (T-354) is merged.
- **H-109** Hand check with real mailboxes after deploy.

(Exact steps in `docs/backlog.md`, "Needs human".)
