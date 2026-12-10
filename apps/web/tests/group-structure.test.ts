// T-306 (spec 13.3, 13.4, 16 test 19), strengthened after review and again in T-308 (step 0 and the review of T-308 to T-310). The group view is a way of looking, never a permission, and
// it stores nothing. Every group file is PARSED with the TypeScript compiler API (so comments, strings, regex literals and JSX text are what the language says they are, and a comment may say
// anything) and checked:
//   * group files issue no query of their own: no property `rpc` / `from` / `schema` (read, call, destructured, bound, bracketed or reached through Reflect), no company client or role guard
//     (the opener allow-list is one file), no `fetch` or `globalThis`, no `@supabase/*` or other client entry point;
//   * nothing reads a lane code or a group from the URL, a form, a cookie, headers or storage (`params`, `searchParams`, `useParams`, `usePathname`, `next/headers`, `location`, ...), and a page
//     or layout under app/group takes nothing but `children`;
//   * IMPORTS are an allow-list per kind of file (`IMPORT_ALLOW`): a value import that is not named there fails (types are free); only `lib/group-home.ts` may import a per-company loader;
//   * (T-374, D-116) the group Mail pane draws the company's own Reply slot: the reader page reaches `components/compose-slot.tsx` (COMPOSE_REACH_ALLOW names every edge down to the composer); no other group file reaches it or the composer.
//   * the whole import GRAPH from every group file (non-group files included) reaches no "use server" file but the pinned sign-out action and none of the named write modules (reply drawer,
//     reply action, news refresh, briefing auto and actions, the Messages send box, any `-actions` file);
//   * no route handler and no server action under app/group; no dynamic import with a computed argument;
//   * no cache key, storage key or log field carrying the word group, and no log line carrying a name, a setting or mail text;
//   * every exported `read*` function of lib/group-home.ts has a "called once per member with exactly the members' lane ids" case in the fake-loader test;
//   * the public readers of lib/group-home are only ever CALLED, directly and without a spread (no alias, `.call/.apply/.bind`, passing on, re-export); what they are given is checked at run time
//     (they accept only the object `loadGroup()` returned: lib/group-home.test.ts).
// The scanner is itself tested against a list of bad samples below. The files scanned are found by walking apps/web/lib and apps/web/components recursively (files AND directories whose name
// starts with `group`) and everything under app/group.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { groupPagePaths, groupPathAllowed } from "@nichols/ui";

const WEB = resolve(__dirname, "..");
/** A connector entry point, written in two parts: packages/connectors' boundary test (src/facade/server-only.test.ts) scans every file outside that package for the literal subpath. */
const GOOGLE_ENTRY = ["@nichols/connectors", "google"].join("/");

// ---------------------------------------------------------------- allow-lists (named; pinned by a test below)

/** T-373: the ONE group file that takes `params` (the lane code of an open mail). */
export const READER_PAGE = "app/group/inbox/@reader/[laneId]/[messageId]/page.tsx";
/** T-401: the open mail of the one Messages page: a copy of the reader page above with the `/group/messages` addresses. Every rule that names READER_PAGE names this one beside it. */
export const READER_PAGE_MSG = "app/group/messages/@reader/[laneId]/[messageId]/page.tsx";
export const READER_PAGES: readonly string[] = [READER_PAGE, READER_PAGE_MSG];
/** T-373: the read part of the Mail pane, split from the compose part; the group view reaches it from the reader page ONLY (a group file never reaches message-page.tsx, mail-compose or reply). */
export const MAIL_READ_FILE = "components/mail-read.tsx";
export const MAIL_READ_REACH_ALLOW: Readonly<Record<string, readonly string[]>> = { [READER_PAGE]: ["MailRead"], [READER_PAGE_MSG]: ["MailRead"] };
/**
 * T-375 (D-116; Saurabh, Dec 6, 2026): the group Teams page draws the company's OWN conversation side with its own Send box, on the right of the list. Same shape as the Reply slot below: ONE new file (`components/chat-side-pane.tsx`, a non-group file)
 * is reached from the group Messages component, and from there the walk may take exactly the edges of PANE_REACH_ALLOW, down to the Send box (`messages-send`, `teams-send-view`: both stay on WRITE_MODULE_DENY) and the client part that holds
 * `MarkRead` (a POST to the company's own read-marker route; `markRead`, the database write, stays on WRITE_NAME_DENY and is never imported by anything reached). The roots are the group Messages page and its component only.
 */
export const MESSAGES_PANE_FILE = "components/chat-side-pane.tsx";
// T-401: the one Messages page draws the same conversation pane for a Teams chat opened by query: its pane component and the reader page that draws it are roots too.
export const PANE_ROOTS: readonly string[] = ["app/group/messages/page.tsx", "components/group-messages-page.tsx", "app/group/messages/@reader/page.tsx", "components/group-messages-pane.tsx"];
export const PANE_REACH_ALLOW: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  "components/group-messages-page.tsx": { [MESSAGES_PANE_FILE]: ["MessagesPane", "MessagesPaneEmpty", "MessagesPaneFrame"] },
  "components/group-messages-pane.tsx": { [MESSAGES_PANE_FILE]: ["MessagesPaneAlone"] },
  [MESSAGES_PANE_FILE]: { "components/messages-chats.tsx": ["ChatsWorkspace", "ConversationSkeleton", "NoChatSelected", "PhoneBack"] },
  "components/messages-chats.tsx": {
    "components/messages-send.tsx": ["Composer", "SendScope"],
    "lib/teams-send-view.ts": ["loadSendView"],
    "components/messages-client.tsx": ["CallButtons", "ConversationMessages", "FocusConversation", "MarkRead", "MessagesRefresh"],
  },
  "components/messages-client.tsx": { "components/messages-send.tsx": ["PendingBubbles"] },
  // the Send box's two helpers (both write-named): the in-flight marker (this tab's session storage; nothing on the server) and the pure text rules
  "components/messages-send.tsx": {
    "lib/teams-send-marker.ts": ["clearTeamsRecords", "MAX_MARKERS", "putMarker", "readMarkers", "removeMarker", "subscribeMarkers", "unresolvedOf"],
    "lib/teams-send-text.ts": ["newRequestId", "normalizeSendText", "SEND_MAX_CHARS", "sendCharCount", "sendTextHash", "sendTextProblem"],
  },
};
/** The non-write-named files each reach family gates (write-named ones are gated as REPLY_TARGETS); every import of one is checked against the family's own table, from the family's own roots. */
export const PANE_GATED_FILES: readonly string[] = [MESSAGES_PANE_FILE, "components/messages-chats.tsx", "components/messages-client.tsx"];

/**
 * T-374 (D-116; Saurabh, Dec 6, 2026): the group Mail pane offers the company's OWN Reply, Reply all and Forward. The slot was split out of message-page.tsx (moved as it was) so the reach is ONE small file, not the company's whole page: the group view
 * reaches `components/compose-slot.tsx` from the reader page ONLY, importing exactly `ComposeSlot` and `composeModeOf`; message-page.tsx itself stays unreachable. From there the walk may take exactly the edges of COMPOSE_REACH_ALLOW below
 * (the composer, and the two write-named files the composer imports) and starts only at the reader page. The slot and the composer act in the mail's own company through its own routes and the approvals module (rule 5); adding an edge is a decision, not an edit.
 */
export const COMPOSE_SLOT_FILE = "components/compose-slot.tsx";
export const COMPOSE_REACH_ALLOW: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  [READER_PAGE]: { [COMPOSE_SLOT_FILE]: ["ComposeSlot", "composeModeOf"] },
  [READER_PAGE_MSG]: { [COMPOSE_SLOT_FILE]: ["ComposeSlot", "composeModeOf"] },
  [COMPOSE_SLOT_FILE]: { "components/mail-compose.tsx": ["MailCompose"] },
  "components/mail-compose.tsx": {
    "lib/reply-client.ts": ["callApprovals", "errorText", "invalidAddresses", "mailStepUpHref", "splitAddresses"],
    "lib/mail-compose-drafts.ts": ["draftItem", "mailComposeDrafts"],
  },
};

/** Files that may read one of the URL / request tokens (for example `searchParams`), by path relative to apps/web, with the tokens they may use. Empty: a later task adds a file here together with its reason. */
export const REQUEST_TOKEN_ALLOW: Readonly<Record<string, readonly string[]>> = {
  // T-312: the group Calendar reads the address's `view` and `date` (the reader keeps those two and validates them with the company Calendar page's parser). No other page reads the address.
  "app/group/calendar/page.tsx": ["searchParams"],
  // T-313: the group Inbox passes the address to its reader, which looks only at `filter`, `view`, `company` (T-327), `mailbox` (T-328) and, for each MEMBER company, that company's cursor key `c.<CODE>` (the code comes from the access check, never from
  // the address: a key for any other code is never looked at; `company` and `mailbox` are only LOOKED UP, see the test "a company code or a connection id from the address is only looked up"). The ONE place a lane code is built into an address key in the group view. T-314: the group Finance reads `period` only.
  "app/group/inbox/page.tsx": ["searchParams"],
  "app/group/finance/page.tsx": ["searchParams"],
  // T-372: the group Messages page passes the address to GroupMessages, which looks at `company` and `account` only, through lib/group-messages-address.ts: each value is LOOKED UP in what the reads returned (a company that shows chats; a connection of a returned row) and never written into a link otherwise.
  "app/group/messages/page.tsx": ["searchParams"],
  // T-373 (D-115; Saurabh's answer of Dec 5, 2026: "Read-only pane"): the group Mail's reading pane. ONE file reads the lane code from the address: the reader page. The code is only a NAME: it is compared, exactly, with the group's members
  // (the access check's list) and only the member's own code goes on; no member, no mail (not found). The list's default page takes `searchParams` like the list page does (the same query, validated by the same reader).
  [READER_PAGE]: ["params", "searchParams"],
  "app/group/inbox/default.tsx": ["searchParams"],
  // T-401: the one Messages page: the open mail's reader (a copy of the one above), the list's default page and the pane's page (the open Teams chat or Signal conversation, looked up in the reads' rows).
  [READER_PAGE_MSG]: ["params", "searchParams"],
  "app/group/messages/default.tsx": ["searchParams"],
  "app/group/messages/@reader/page.tsx": ["searchParams"],
};
/** Pages under app/group that may take a prop besides `children`, by path, with the names. Only the group Calendar, Inbox and Finance pages, for `searchParams` (see REQUEST_TOKEN_ALLOW). */
export const PAGE_PROP_ALLOW: Readonly<Record<string, readonly string[]>> = {
  "app/group/calendar/page.tsx": ["searchParams"],
  "app/group/inbox/page.tsx": ["searchParams"],
  "app/group/finance/page.tsx": ["searchParams"],
  "app/group/messages/page.tsx": ["searchParams"],
  // T-373: the reader page (`params`, `searchParams`), the list's default page (`searchParams`) and the Mail layout (its `reader` slot: the parallel route's pane).
  [READER_PAGE]: ["params", "searchParams"],
  "app/group/inbox/default.tsx": ["searchParams"],
  "app/group/inbox/layout.tsx": ["reader"],
  // T-401: the one Messages page: the same shapes.
  [READER_PAGE_MSG]: ["params", "searchParams"],
  "app/group/messages/default.tsx": ["searchParams"],
  "app/group/messages/@reader/page.tsx": ["searchParams"],
  "app/group/messages/layout.tsx": ["reader"],
};
/**
 * Connector entry points a file REACHED from a group file may import (T-315: the Messages chat list is a live Microsoft Graph read behind the company page's own loaders, `lib/teams-chats.ts`
 * and the connect state `lib/teams-connection.ts`). By file, with the exact specifiers: a group file itself still imports no connector (BANNED), and any other reached file that imports one is
 * reported. Adding a file or a specifier here is a decision, not an edit.
 */
export const CONNECTOR_REACH_ALLOW: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  "lib/teams-chats.ts": {
    "@nichols/connectors/teams-reader": ["listChats", "listMessages", "openChat"],
    "@nichols/connectors/teams-pure": ["callBlockReason", "chatIsUnread", "openChatUrl"],
  },
  "lib/teams-connection.ts": { "@nichols/connectors/oauth": ["MAIL_CONNECT_ROLES"], "@nichols/connectors/teams-settings": ["teamsSettingsOf"] },
  "lib/google-connection.ts": { "@nichols/connectors/oauth": ["CONNECT_ROLES", "MAIL_CONNECT_ROLES"], "@nichols/connectors/mail-policy": ["mailAccountAllowed"] },
  // T-313: the company Inbox's list loaders live in lib/inbox.ts, which also builds the "Open in Gmail" address of one message (`gmailThreadUrl`: a pure string function, no call to Google). The group Inbox
  // imports `inboxFor` and `waitingFor` from there and never the message reader (`messageFor`, `openMessage`, which take a body reader from the caller).
  "lib/inbox.ts": { "@nichols/connectors/comms": ["gmailThreadUrl"] },
  // T-373: the read part of the Mail pane reads ONE mail live (`readBody`, the facade's reader; the proof of the mail and the lane check come before it, in the same file). Reached from the reader page only (MAIL_READ_REACH_ALLOW).
  "components/mail-read.tsx": { "@nichols/connectors/facade": ["readBody"] },
  // T-375: the Send box's pure text rules (the length limit and the normaliser; no call to Microsoft). Reached from the group Messages pane only (PANE_REACH_ALLOW).
  "lib/teams-send-text.ts": { "@nichols/connectors/teams-pure": ["TEAMS_TEXT_MAX_CHARS", "normalizeTeamsText", "teamsCodePoints", "teamsTextProblemCode"] },
};
/**
 * Database writes that live in a file the group legitimately reaches (T-315: `lib/teams-chats.ts` reads the Teams read markers from `lib/teams-reads.ts`, which also exports `markRead`, a write).
 * By resolved file, with the names no reached file may import from it (a namespace, default or re-export import counts as importing them). The file is not moved: the company Messages page and
 * its route keep their imports unchanged, and the reach rule reports the name instead.
 */
export const WRITE_NAME_DENY: Readonly<Record<string, readonly string[]>> = { "lib/teams-reads.ts": ["markRead"] };
/**
 * Files that may open a company (`requireLane`, `requireRole`, `getLaneClient`, `getLaneJobClient`). Exactly one: the fan-out file, which has the fake-loader test (lib/group-home.test.ts) that
 * proves each loader is called once per member with exactly the members' lane ids (spec 13.3), never "group", an array or undefined. Adding a file here is a decision, not an edit.
 */
export const COMPANY_OPENER_ALLOW: readonly string[] = ["lib/group-home.ts"];
/** Group files that may use fetch(). Empty: a group page reads stored data only and calls no URL. */
export const FETCH_ALLOW: readonly string[] = [];
/** Files that start with "use server" and may be reached from a group file: the sign-out action every company layout also passes to the shell (signing out writes nothing outside the session). */
export const SERVER_ACTION_REACH_ALLOW: readonly string[] = ["app/sign-in/actions.ts", "app/group/combined-summary-actions.ts"];
/**
 * T-323 (docs/specs/group-summary.md 6.7): the ONE "use server" file under app/group. It matches WRITE_MODULE_DENY (`[\w-]+-actions`), and the pattern is NOT loosened: this file is let through BY EXACT PATH, only along the
 * edges of ACTION_REACH_ALLOW below, and the scan of the file itself (exports, parameters, imports) is pinned further down.
 */
export const ACTION_FILE = "app/group/combined-summary-actions.ts";
/** The three exports of ACTION_FILE, each taking NO parameter (nothing from the client: no lane, no id, no flag). */
export const ACTION_EXPORTS: readonly string[] = ["ensureCombinedSummary", "regenerateCombinedSummary", "combinedSummaryState"];
/**
 * Who may import ACTION_FILE, and which names: by importing file (path relative to apps/web). The card READS the state while it renders (a read: no claim, no model call); the automatic start and the Regenerate
 * menu are the two client components. A second importer, another name, a namespace, default or re-export import is reported (here, in the reach walk and in the import allow-list).
 */
export const ACTION_REACH_ALLOW: Readonly<Record<string, readonly string[]>> = {
  "components/group-home-combined-summary.tsx": ["combinedSummaryState"],
  "components/combined-summary-auto.tsx": ["ensureCombinedSummary", "combinedSummaryState"],
  "components/combined-summary-menu.tsx": ["regenerateCombinedSummary", "combinedSummaryState"],
};
/** T-323: the group files whose import graph may contain ACTION_FILE at all (the edges say HOW it is imported; this says FROM WHERE the walk may start): the Home page, the card and the two client components. */
export const ACTION_REACH_ROOTS: readonly string[] = ["app/group/page.tsx", "components/group-home-combined-summary.tsx", "components/combined-summary-auto.tsx", "components/combined-summary-menu.tsx"];
/**
 * The combined summary run (model call, claims, saves). NOT a group file (its name keeps it outside the group scan, so the AI ban on group files stays as it is); its own import graph is policed by
 * tests/combined-summary-structure.test.ts. The reach walk lets exactly ONE edge reach it, ACTION_FILE importing these two names, and does not walk into it (it imports the model module on purpose).
 */
export const RUN_FILE = "lib/combined-summary-run.ts";
export const RUN_IMPORTERS: Readonly<Record<string, readonly string[]>> = { [ACTION_FILE]: ["combinedSummaryPoll", "startCombinedSummary"] };
/**
 * Group files that are not found by a `group` in their name: the two client components of the combined summary (T-323), named by the spec and scanned like every group file. Adding one is a decision, not an edit.
 */
export const EXTRA_GROUP_FILES: readonly string[] = ["components/combined-summary-auto.tsx", "components/combined-summary-menu.tsx"];
/** Modules no group file may reach through any chain of imports: anything that writes (reply, news refresh, briefing runs, Messages send) or is a server action. Matched on the file's base name. */
export const WRITE_MODULE_DENY = /(?:^|\/)(?:reply-drawer|reply-action|reply-client|reply|news-refresh|news-run|briefing-auto|briefing-actions|news-actions|messages-send|teams-send[\w-]*|mail-compose[\w-]*|[\w-]+-actions)\.(?:ts|tsx|js|mjs)$/;

/**
 * T-316 (Reply on a group Home row): the ONE way a group file may reach a write module. By EDGE: the importing file (path relative to apps/web) -> the write module it may import -> the exact value names it may
 * import from it. Every other edge to a file matching WRITE_MODULE_DENY (a second importer, another name, a namespace, default or re-export import) is reported, so the Calendar, Inbox, Finance, Messages and
 * Contacts pages, which never import the attention list, still reach no reply module. The chain is the company Home's own Reply control: the attention list draws `ReplyAction`, which opens `ReplyDrawer`,
 * which calls the existing company route through `reply-client` (`/api/lanes/{laneId}/approvals`, which re-checks everything and only PROPOSES; the send waits for the approval step, rule 5). Adding an edge is a decision, not an edit.
 */
export const REPLY_REACH_ALLOW: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  "components/group-home-attention.tsx": { "components/reply-action.tsx": ["ReplyAction"] },
  "components/reply-action.tsx": { "components/reply-drawer.tsx": ["ReplyDrawer"] },
  "components/reply-drawer.tsx": { "lib/reply-client.ts": ["callApprovals", "errorText", "invalidAddresses", "splitAddresses", "stepUpHref"] },
};

/**
 * T-316: the group files whose import graph may contain a reply module at all: the group Home page and its attention list. The edges above say HOW a reply module may be imported; this says FROM WHERE
 * the walk may start. Any other group file that reaches one, even along the allowed edges (by importing the attention list, or a name the attention list re-binds), is reported.
 */
export const REPLY_REACH_ROOTS: readonly string[] = ["app/group/page.tsx", "components/group-home-attention.tsx"];

type Allow = Readonly<Record<string, readonly string[] | "*">>;
/** Free for every group file: React, links and the shared UI package. */
const COMMON: Allow = { react: "*", "next/link": "*", "@nichols/ui": "*" };
/**
 * VALUE imports a group file may make, per kind of file, by package name or by path (relative to apps/web, no extension) with the names allowed (`"*"` = any). Imports of other GROUP files, and
 * type-only imports, are free. A new import needs a visible edit here. Only the fan-out kind may import a per-company loader.
 */
export const IMPORT_ALLOW: Readonly<Record<"fanout" | "merge" | "sections" | "access" | "component" | "page" | "action" | "client", Allow>> = {
  fanout: {
    "@nichols/core/auth": ["AuthError"],
    "lib/approvals-count": ["waitingCount"],
    "lib/briefing": ["briefingFor", "latestBriefing", "withSummaryApplied"],
    "lib/first-name": ["firstNameFor"],
    "lib/guards": ["guards"],
    "lib/home-finance": ["hasFinanceView", "homeFinanceFor"],
    "lib/home-tz": ["HOME_TZ"],
    "lib/lane-modules": ["laneGate"],
    // T-313: the company Inbox page's own two list loaders, its address parser and its page size. (Not `messageFor` / `openMessage`: no body is read.)
    // T-327 / T-328: `mailboxesFor` (the caller's own mailboxes of one company, for the chips of a company whose list was not read) and `mailboxIdOf` (the SHAPE check of a connection id from the address; the id is still looked up
    // among the caller's own mailboxes by the loader before any use).
    "lib/inbox": ["PAGE_SIZE", "inboxFor", "isWaitingView", "mailboxIdOf", "mailboxesFor", "parseInboxQuery", "waitingFor"],
    // T-314: the company Finance page's other three reads and its `?period=` parser.
    "lib/home-finance-detail": ["homeFinanceDetailFor"],
    "lib/finance-page": ["financeOverviewFor", "financePnlFor", "parsePeriod"],
    // T-312: the company Calendar page's own loader, and the parser, the period and the day of its address.
    "lib/calendar-page": ["calendarFor"],
    "lib/calendar-time": ["parseCalendarQuery", "periodFor", "ymdOf"],
    // T-315: the company Messages page's own connect state and chat-list read.
    "lib/teams-chats": ["loadChatLists"],
    "lib/teams-connection": ["teamsSectionFor"],
    "lib/teams-messages": ["messagesStateOf"],
    // T-322: the combined summary's two per-company reads (lib/combined-summary: reads only). Never `lib/combined-summary-run` (the run: model call, claims, saves).
    "lib/combined-summary": ["combinedEligible", "latestCombined"],
    // T-396: the person's own Signal conversations of one company (the company Messages page's own read: database only, never the bridge).
    "lib/signal-texts-real": ["signalGroupFor"],
  },
  // T-318: mergeSummaries is pure; it takes the display rules and the time wording company Home's summary uses (home-text, news-time) and the stale-data line.
  merge: { "@nichols/briefing/domain": ["attentionBand", "formatDateTimeIn", "sameInvitation", "staleDataLine"], "lib/home-text": ["fieldText", "sentencesText"], "lib/news-time": ["newsTime"] },
  // T-345: the `sum` kind (lib/group-money-sum.ts, T-317) is gone with the file: group Home no longer draws money.
  sections: {},
  // T-323: the ONE server action file (ACTION_FILE). Nothing else: the session's own lane list, the group setting, the run's two entry functions, the auth error and `after`. A new import is a visible edit of this list.
  action: {
    "@nichols/core/auth": ["AuthError"],
    "lib/guards": ["guards"],
    "lib/group-lanes": ["groupLanes"],
    "lib/group-setting": ["readGroupSetting"],
    "lib/combined-summary-run": ["combinedSummaryPoll", "startCombinedSummary"],
    "next/server": ["after"],
  },
  // T-323: the two client components of the combined summary (EXTRA_GROUP_FILES): React, the router hook and (per file, IMPORT_ALLOW_FILE) the action file. Nothing else.
  client: { react: "*", "next/navigation": ["useRouter"] },
  access: {
    react: ["cache"],
    "next/navigation": ["redirect"],
    "next/server": ["connection"],
    "@nichols/core/auth": ["AuthError"],
    "@nichols/core/env/server": ["getGroupViewSetting"],
  },
  component: {
    ...COMMON,
    "@nichols/briefing/domain": ["aheadSummaryText", "formatDayIn"],
    "lib/home-tz": ["HOME_TZ"],
    "lib/fresh-window": ["freshWindowText"],
    "lib/home-finance": ["connectionNote"],
    "components/attention-rows": ["AttentionRow", "LookAheadRow", "TodayEventRow"],
    "components/home-ai-briefing": ["notesByMessage"],
    // T-312: the company Calendar page's toolbar, views and colours (one drawing, no copy). T-315: the one function that builds a chat's address in a company's Messages page.
    "components/calendar-page": ["MonthView", "TimeView", "Toolbar", "paint"],
    // T-363: the Calendar's one card (its toolbar's pressed-control marks); T-362: the round initials mark of a chat row (a pure function).
    "components/calendar-nav": ["CalendarFrame"],
    "lib/chat-memory": ["initialsOf"],
    "components/page-skeleton": ["CardSkeleton"],
    "lib/messages-href": ["hrefFor"],
    // T-313: the company Inbox's row (one drawing, no copy). T-314: the company Finance page's four figure cards and its period toggle, and the report tabs' names and addresses.
    "components/inbox-row": ["InboxListRow", "inboxWhen"],
    // T-364: the shared joined control (links only; the menu form is its own client file).
    "components/joined-control": ["JoinedControl"],
    "components/finance-page": ["KPI_CARDS", "PeriodLinksAt"],
    "lib/finance-reports": ["FINANCE_TABS"],
  },
  page: {
    ...COMMON,
    "next/navigation": ["notFound"],
    "lib/brand": ["BRAND"],
    "lib/format-date": ["eyebrowDate"],
    "lib/home-tz": ["HOME_TZ"],
    "components/page-skeleton": ["CardSkeleton", "PageSkeleton"],
    "components/home-auto-refresh": ["HomeAutoRefresh"],
    "components/shell": ["Shell"],
    "components/shell-fallback": ["ShellFallback"],
    "components/sign-out-form": ["SignOutForm"],
    "components/theme-toggle": ["ThemeToggle"],
    "app/sign-in/actions": ["signOut"],
  },
};

/** Imports granted to ONE file on top of its kind's list (by path relative to apps/web). Only the access check opens the guards (to read the person's own lane list and session). */
export const IMPORT_ALLOW_FILE: Readonly<Record<string, Allow>> = {
  "lib/group-page.ts": { "lib/guards": ["guards"] },
  // T-316: company Home's two Reply answers, read once per member company in the fan-out file (reads only). The Microsoft check comes ready-made: no group file imports the approvals module.
  "lib/group-home.ts": { "lib/lane-modules": ["emailWriteAllowed"], "lib/reply-microsoft-live": ["microsoftReplyableFor"] },
  // T-316: the attention list is the one group component that draws company Home's Reply control (see REPLY_REACH_ALLOW).
  "components/group-home-attention.tsx": { "components/reply-action": ["ReplyAction"] },
  // T-323: the summary card draws the two client components and reads the combined state (ACTION_REACH_ALLOW says which names).
  "components/group-home-combined-summary.tsx": { "components/combined-summary-auto": ["CombinedSummaryAuto"], "components/combined-summary-menu": ["CombinedSummaryMenu"] },
  // T-375: the group Messages list draws the company's own conversation pane and its two-column frame (see PANE_REACH_ALLOW).
  "components/group-messages-page.tsx": { "components/chat-side-pane": ["MessagesPane", "MessagesPaneEmpty", "MessagesPaneFrame"] },
  // T-373: the group Mail list's rows are the company list's row link (it marks the open row and shows the pane's header at the click).
  "components/group-inbox-page.tsx": { "components/selectable-row-link": ["SelectableRowLink"] },
  // T-379: the group Tasks page draws the ported Tasks app (a client component tree; it reaches no connector value, no approvals code, no server action and no write module: the reach walk below checks it).
  "components/group-tasks-page.tsx": { "components/tasks/tasks-app": ["TasksApp"] },
  // T-401: the one Messages page: its list draws the Mail list's row link and the sender's name the way the company row does; its pane draws the company's Teams pane and Signal pane (see PANE_REACH_ALLOW); its layout draws the Mail page's frame (with the address's open item) and scope.
  "components/group-messages-all.tsx": { "components/selectable-row-link": ["SelectableRowLink"], "@nichols/briefing/domain": ["senderLabel"] },
  "components/group-messages-pane.tsx": { "components/chat-side-pane": ["MessagesPaneAlone"], "components/signal/signal-group-pane": ["SignalGroupPane"] },
  "app/group/messages/layout.tsx": { "components/messages-query-frame": ["MessagesQueryFrame"], "components/inbox-scope": ["InboxScope"] },
  [READER_PAGE_MSG]: { "components/module-gate": ["ModuleGate"], "components/mail-read": ["MailRead"], "components/inbox-settled": ["MailSettled"], "components/compose-slot": ["ComposeSlot", "composeModeOf"] },
  // T-373: the Mail layout draws the company Mail page's own two panes (the client frame and its scope).
  "app/group/inbox/layout.tsx": { "components/inbox-frame": ["InboxFrame"], "components/inbox-scope": ["InboxScope"] },
  // T-373: the reader page draws the company's own module gate and the READ part of the company pane and (T-374) the company's own Reply slot, split out as components/compose-slot.tsx (never message-page.tsx).
  // T-374: and the company's own Reply slot (see COMPOSE_REACH_ALLOW), never message-page.tsx.
  [READER_PAGE]: { "components/module-gate": ["ModuleGate"], "components/mail-read": ["MailRead"], "components/inbox-settled": ["MailSettled"], "components/compose-slot": ["ComposeSlot", "composeModeOf"] },
};

/**
 * The ONLY names a group file other than lib/group-home.ts may import (as values) from lib/group-home, with how many arguments each may be called with (A2, review M1). `realDeps` and `perLane` stay
 * inside the fan-out file; a deps override or the wider `group.lanes` cannot be passed from outside. Adding a name is a decision, not an edit.
 */
export const GROUP_HOME_PUBLIC: Readonly<Record<string, number>> = { readBriefings: 2, readApprovals: 1, groupFirstName: 1, settled: 1, readCalendars: 2, readMessages: 1, readGroupModules: 1, readInbox: 2, readFinancePage: 2, offeredGroupPages: 2, readCombined: 1, readGroupTasks: 1, readSignal: 1 };
/** Identifiers no group file but the fan-out file may use at all. */
export const FANOUT_ONLY_IDENTIFIERS: readonly string[] = ["realDeps", "perLane", "groupFirstNameWith", "readBriefingsWith", "readApprovalsWith", "readCalendarsWith", "readMessagesWith", "readGroupModulesWith", "readInboxWith", "readFinancePageWith", "readCombinedWith", "readGroupTasksWith", "readSignalWith"];
const FANOUT_FILE = "lib/group-home.ts";
const isGroupHomeModule = (p: string) => p.replace(/\.(?:[cm]?[jt]sx?)$/, "") === "lib/group-home";

export type GroupKind = keyof typeof IMPORT_ALLOW;
/** The kind of a group file, from its path (relative to apps/web). */
export function kindOf(rel: string): GroupKind {
  if (rel === ACTION_FILE) return "action";
  if (EXTRA_GROUP_FILES.includes(rel)) return "client";
  if (rel === "lib/group-home.ts") return "fanout";
  if (rel === "lib/group-merge.ts") return "merge";
  if (rel === "lib/group-sections.ts") return "sections";
  if (rel.startsWith("lib/")) return "access";
  if (rel.startsWith("components/")) return "component";
  return "page";
}
/** Whether a path (relative to apps/web, with or without an extension) is ACTION_FILE. */
const isActionFile = (p: string) => p.replace(/\.(?:[cm]?[jt]sx?)$/, "") === ACTION_FILE.replace(/\.ts$/, "");
/** A path (relative to apps/web, any extension or none) that is itself a group file: imports of those are free. */
const isGroupLocal = (p: string) => /^(?:lib|components)\/(?:[^/]+\/)*group[^/]*(?:\/|$)/.test(p) || p.startsWith("app/group/");

// ---------------------------------------------------------------- the scanner

const sourceFile = (rel: string, text: string) => ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(rel) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
function walkNodes(node: ts.Node, fn: (n: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (c) => walkNodes(c, fn));
}

const REQUEST_IDENTIFIERS = ["useParams", "usePathname", "useSearchParams", "useSelectedLayoutSegment", "useSelectedLayoutSegments", "nextUrl", "localStorage", "sessionStorage", "searchParams", "params"] as const;
const DB_NAMES = new Set(["rpc", "from", "schema"]);
const COMPANY_OPENER_NAMES = new Set(["requireLane", "requireRole", "getLaneClient", "getLaneJobClient"]);
/** The built-ins whose `.from` is not a database call: an exact list (a name merely ENDING in "Array" is not one). */
const NOT_DB_OWNER = new Set(["Array", "Buffer", "ArrayBuffer", "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array"]);
/** AI and connector modules: no group file may import one, and none may be reached from a group file. */
const AI_OR_CONNECTOR_IMPORT = /^(?:@nichols\/ai(?:\/.*)?|@nichols\/connectors(?:\/.*)?|@anthropic-ai\/.*|openai(?:\/.*)?)$/i;
const BANNED_IMPORT = /^(?:next\/headers|@nichols\/core\/(?:lane-router|db|inngest|secrets|audit)(?:\/.*)?|@supabase\/.*|.*-actions(?:\.[a-z]+)?|.*briefing-auto(?:\.[a-z]+)?)$/i;

const strLike = (n: ts.Node | undefined): string | null => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
const isConcat = (n: ts.Node): boolean => ts.isTemplateExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && (strLike(n.left) !== null || strLike(n.right) !== null || ts.isTemplateExpression(n.left) || ts.isTemplateExpression(n.right) || isConcat(n.left) || isConcat(n.right)));

/** A literal import specifier with whether the import is type-only and the value names it brings (default = "default", namespace = "*"). */
type ImportInfo = { spec: string; typeOnly: boolean; names: string[]; /** True for `export ... from "x"` (a re-export). */ reexport?: true };
/** Every import, re-export, dynamic import and require in a parsed file. A computed dynamic import or require is reported separately. */
export function importsOf(sf: ts.SourceFile): { imports: ImportInfo[]; computed: string[] } {
  const imports: ImportInfo[] = [];
  const computed: string[] = [];
  walkNodes(sf, (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const names: string[] = [];
      if (c?.name) names.push("default");
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.push("*");
        else for (const e of c.namedBindings.elements) if (!e.isTypeOnly) names.push((e.propertyName ?? e.name).text);
      }
      imports.push({ spec: n.moduleSpecifier.text, typeOnly: c?.isTypeOnly === true || (c?.namedBindings !== undefined && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly) && !c.name), names });
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const names = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text) : ["*"];
      imports.push({ spec: n.moduleSpecifier.text, typeOnly: n.isTypeOnly, names, reexport: true });
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      const lit = strLike(n.arguments[0]);
      if (lit === null) computed.push(n.expression.kind === ts.SyntaxKind.ImportKeyword ? "import() with a computed argument" : "require() with a computed argument");
      else imports.push({ spec: lit, typeOnly: false, names: ["*"] });
    }
  });
  return { imports, computed };
}

/** Specifiers of every import / export-from / dynamic import / require with a literal argument. */
export function importSpecifiers(code: string, rel = "x.ts"): string[] {
  return importsOf(sourceFile(rel, code)).imports.map((i) => i.spec);
}

/** Whether a file's directive prologue holds "use server" (comments and blank lines before it do not hide it). */
export function startsWithUseServer(text: string): boolean {
  const sf = sourceFile("x.ts", text);
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) {
      if (st.expression.text === "use server") return true;
      continue;
    }
    break;
  }
  return false;
}

const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];
/** Path (relative to apps/web, no extension handling) of a relative or `@/` import, or null for a package import. */
export function resolveSpecifier(rel: string, spec: string): string | null {
  const parts: string[] = [];
  let base: string[];
  if (spec.startsWith("@/")) base = [];
  else if (spec.startsWith("./") || spec.startsWith("../")) base = rel.split("/").slice(0, -1);
  else return null;
  for (const seg of [...base, ...spec.replace(/^@\//, "").split("/")]) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

/** The existing file a local specifier leads to, with its text, using `read` (path relative to apps/web → text or null). */
function resolveFile(rel: string, spec: string, read: (path: string) => string | null): { path: string; text: string } | null {
  const base = resolveSpecifier(rel, spec);
  if (base === null) return null;
  for (const suffix of RESOLVE_SUFFIXES) {
    const text = read(base + suffix);
    if (text !== null) return { path: base + suffix, text };
  }
  return null;
}

const REPLY_TARGETS = new Set([...Object.values(REPLY_REACH_ALLOW), ...Object.values(COMPOSE_REACH_ALLOW), ...Object.values(PANE_REACH_ALLOW)].flatMap((m) => Object.keys(m)));
/** T-374, T-375: the reach families beside the group Home reply chain: each has its own roots (where a walk may start), its own edges and the files (not write-named) it gates. The families never mix. */
const FAMILIES: readonly { roots: readonly string[]; allow: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>; files: readonly string[] }[] = [
  { roots: READER_PAGES, allow: COMPOSE_REACH_ALLOW, files: [COMPOSE_SLOT_FILE] },
  { roots: PANE_ROOTS, allow: PANE_REACH_ALLOW, files: PANE_GATED_FILES },
];

/** Parsed value imports per file path (module level, so every group file's walk shares them). */
const PARSED = new Map<string, { text: string; imports: ImportInfo[]; useServer: boolean }>();

/**
 * Everything a group file reaches through value imports, through ANY number of levels (non-group files included), that must not be reachable: a "use server" file other than the pinned
 * sign-out action, a module on the write deny-list, or a file that imports an AI or connector module. Returns `"{via chain}"` strings. `read` returns a file's text by path relative to apps/web, or null when there is none.
 */
export function reachableForbidden(start: string, source: string, read: (path: string) => string | null): string[] {
  const out: string[] = [];
  const factsOf = (path: string, text: string) => {
    // The graphs of the group files overlap almost completely; parse each file once (keyed by path, valid only for the same text).
    const hit = PARSED.get(path);
    if (hit && hit.text === text) return hit;
    const imports = importsOf(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)).imports;
    const facts = { text, imports, useServer: startsWithUseServer(text) };
    PARSED.set(path, facts);
    return facts;
  };
  const seen = new Set<string>([start]);
  const queue: { path: string; text: string; chain: string[] }[] = [{ path: start, text: source, chain: [start] }];
  while (queue.length > 0) {
    const cur = queue.shift() as { path: string; text: string; chain: string[] };
    for (const imp of factsOf(cur.path, cur.text).imports) {
      if (imp.typeOnly) continue;
      const f = resolveFile(cur.path, imp.spec, read);
      if (!f) continue;
      // A write that lives in a reached file (the Teams read markers' `markRead`): importing it by name, as a namespace or as a re-export is reported. Checked on EVERY import
      // of that file, before the "already walked" test: a second import statement, or a later file importing it, is the same write.
      for (const n of WRITE_NAME_DENY[f.path] ?? []) if (imp.names.some((x) => x === n || x === "*" || x === "default")) out.push(`${[...cur.chain, f.path].join(" > ")} > ${n}`);
      // T-316: a pinned reply module is reached only along an edge of REPLY_REACH_ALLOW, with exactly the names listed (checked on EVERY import, like the write names above).
      // T-374, T-375: from the reader page the table is COMPOSE_REACH_ALLOW, from the group Messages page and its component PANE_REACH_ALLOW (each family's own start), from every other start it is the reply one; the tables never mix.
      const family = FAMILIES.find((x) => x.roots.includes(start));
      const pinned = WRITE_MODULE_DENY.test(f.path) && REPLY_TARGETS.has(f.path);
      if (pinned) {
        const allowed = (family ? family.allow : REPLY_REACH_ALLOW)[cur.path]?.[f.path];
        if (!(family !== undefined || REPLY_REACH_ROOTS.includes(start)) || allowed === undefined || imp.reexport === true || !imp.names.every((n) => allowed.includes(n))) {
          out.push([...cur.chain, f.path].join(" > "));
          continue;
        }
      }
      // T-323: ACTION_FILE (it matches WRITE_MODULE_DENY; the pattern is not loosened) is reached only from the importers of ACTION_REACH_ALLOW with exactly their names, checked on EVERY import. It is then walked
      // like any reached file (its own imports are pinned by the "action" kind). The run it imports is a boundary: exactly one edge may reach it (RUN_IMPORTERS) and it is not walked into (it imports the model
      // module on purpose; tests/combined-summary-structure.test.ts walks its graph).
      const toAction = f.path === ACTION_FILE;
      if (toAction) {
        const allowed = ACTION_REACH_ALLOW[cur.path];
        if (!ACTION_REACH_ROOTS.includes(start) || allowed === undefined || imp.reexport === true || !imp.names.every((n) => allowed.includes(n))) {
          out.push([...cur.chain, f.path].join(" > "));
          continue;
        }
      }
      // T-373: the read part of the Mail pane is reached ONLY from the reader page (as its start), importing exactly `MailRead` (checked on EVERY import). Any other start, importer, name, namespace, default or re-export is reported.
      if (f.path === MAIL_READ_FILE) {
        const allowed = MAIL_READ_REACH_ALLOW[cur.path];
        if (!READER_PAGES.includes(start) || allowed === undefined || imp.reexport === true || !imp.names.every((n) => allowed.includes(n))) {
          out.push([...cur.chain, f.path].join(" > "));
          continue;
        }
      }
      // T-374, T-375: a file a reach family gates (the Reply slot; the Teams pane, its conversation side and its client part) is reached ONLY from that family's own start, along an edge of its table, importing exactly the names of that edge
      // (checked on EVERY import). Any other start, importer, name, namespace, default or re-export is reported.
      const gate = FAMILIES.find((x) => x.files.includes(f.path));
      if (gate) {
        const allowed = gate.allow[cur.path]?.[f.path];
        if (!gate.roots.includes(start) || allowed === undefined || imp.reexport === true || !imp.names.every((n) => allowed.includes(n))) {
          out.push([...cur.chain, f.path].join(" > "));
          continue;
        }
      }
      if (f.path === RUN_FILE) {
        const allowed = RUN_IMPORTERS[cur.path];
        if (allowed === undefined || imp.reexport === true || !imp.names.every((n) => allowed.includes(n))) out.push([...cur.chain, f.path].join(" > "));
        continue; // a boundary: never walked into from a group file
      }
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      const chain = [...cur.chain, f.path];
      // A reached file that imports an AI or connector module: a group page may never lead to a model call or an external API (rule 4, 9).
      for (const inner of factsOf(f.path, f.text).imports) {
        if (inner.typeOnly || !AI_OR_CONNECTOR_IMPORT.test(inner.spec)) continue;
        const names = CONNECTOR_REACH_ALLOW[f.path]?.[inner.spec];
        if (names === undefined) out.push(`${chain.join(" > ")} > ${inner.spec}`);
        else if (inner.reexport === true) out.push(`${chain.join(" > ")} > ${inner.spec} (re-export)`);
        else for (const n of inner.names) if (!names.includes(n)) out.push(`${chain.join(" > ")} > ${inner.spec} (${n === "*" ? "namespace import" : n})`);
      }
      if (WRITE_MODULE_DENY.test(f.path) && !pinned && !toAction) out.push(chain.join(" > "));
      else if (factsOf(f.path, f.text).useServer && !SERVER_ACTION_REACH_ALLOW.includes(f.path)) out.push(chain.join(" > "));
      else queue.push({ path: f.path, text: f.text, chain });
    }
  }
  return out;
}

/** Value imports of a group file that are not on its kind's allow-list (empty = fine). Other group files and type-only imports are free. */
export function importViolations(rel: string, source: string, kindOverride?: GroupKind): string[] {
  const kindAllow = IMPORT_ALLOW[kindOverride ?? kindOf(rel)];
  const fileAllow = IMPORT_ALLOW_FILE[rel] ?? {};
  const out: string[] = [];
  for (const imp of importsOf(sourceFile(rel, source)).imports) {
    if (imp.typeOnly) continue;
    const local = resolveSpecifier(rel, imp.spec);
    if (local !== null && isGroupLocal(local)) {
      const last = local.split("/").pop() ?? "";
      // A group-local import is free only when the target is a file the scan reads: never a test or spec file, never an extension the scan does not read.
      if (/\.(?:test|spec)(?:\.|$)/.test(last)) out.push(`import of a test file: ${imp.spec}`);
      else if (isActionFile(local)) {
        // T-323: the one action file, by exact path, from the pinned importers only, with the pinned names (a namespace, default or re-export import is not a name on the list).
        const allowed = ACTION_REACH_ALLOW[rel];
        if (allowed === undefined) out.push(`import of the action file from a file that may not: ${imp.spec}`);
        else for (const n of imp.names) if (!allowed.includes(n) || imp.reexport === true) out.push(`import not on the allow-list: ${n} from ${imp.spec}`);
      }
      else if (/\.[A-Za-z0-9]+$/.test(last) && !EXT.test(last)) out.push(`import of a file the scan does not read: ${imp.spec}`);
      else if (isGroupHomeModule(local) && rel !== FANOUT_FILE) for (const n of imp.names) if (!Object.hasOwn(GROUP_HOME_PUBLIC, n)) out.push(`import not on the allow-list: ${n} from ${imp.spec} (only ${Object.keys(GROUP_HOME_PUBLIC).join(", ")} and types)`);
      continue;
    }
    const key = local ?? imp.spec;
    const lists = [kindAllow[key], fileAllow[key]].filter((a): a is readonly string[] | "*" => a !== undefined);
    if (lists.length === 0) out.push(`import not on the allow-list: ${imp.spec}`);
    else if (!lists.includes("*")) for (const n of imp.names) if (!lists.some((a) => a !== "*" && a.includes(n))) out.push(`import not on the allow-list: ${n} from ${imp.spec}`);
  }
  return out;
}

/** Local names under which a file imports value names from lib/group-home (alias → imported name). */
function groupHomeAliases(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.importClause?.isTypeOnly) continue;
    const local = resolveSpecifier(sf.fileName, st.moduleSpecifier.text);
    if (local === null || !isGroupHomeModule(local)) continue;
    const nb = st.importClause?.namedBindings;
    if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) if (!e.isTypeOnly) out.set(e.name.text, (e.propertyName ?? e.name).text);
  }
  return out;
}

/**
 * T-323: what ACTION_FILE may export, and how. Exactly the names of ACTION_EXPORTS, each an `export async function` (a declaration in this file) with NO parameter; no default export, no `export *`, no
 * re-export, no `export { x }` / `export =`, no exported variable or class. The file starts with "use server" and nothing else in it starts one.
 */
export function actionFileViolations(sf: ts.SourceFile): string[] {
  const v: string[] = [];
  const names: string[] = [];
  if (!startsWithUseServer(sf.text)) v.push("the action file does not start with use server");
  for (const st of sf.statements) {
    const exported = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(st) && exported) {
      if (isDefault || !st.name) v.push("the action file has a default export");
      else {
        names.push(st.name.text);
        if (st.parameters.length > 0) v.push(`the action ${st.name.text} takes a parameter`);
        if (!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) v.push(`the action ${st.name.text} is not async`);
      }
    } else if (ts.isExportAssignment(st)) v.push("the action file has a default export");
    else if (ts.isExportDeclaration(st)) {
      if (st.isTypeOnly) continue;
      if (st.moduleSpecifier) v.push("the action file re-exports");
      else if (!(st.exportClause && ts.isNamedExports(st.exportClause) && st.exportClause.elements.every((e) => e.isTypeOnly))) v.push("the action file exports a name that is not a function declared as an export");
    } else if (exported && (ts.isVariableStatement(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st))) v.push("the action file exports something that is not an async function");
  }
  // T-323 review: Next calls an action with whatever the client serialised. With no parameter nothing of it is bound by name, but `arguments` would bring it back: the identifier is banned anywhere in the file
  // (also `.call` / `.apply` / `.bind` on one of the three exports, which could hand an action values to capture).
  walkNodes(sf, (n) => {
    if (ts.isIdentifier(n) && n.text === "arguments") v.push("the action file uses arguments");
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && (ACTION_EXPORTS as readonly string[]).includes(n.expression.text) && /^(?:call|apply|bind)$/.test(n.name.text)) v.push(`the action file uses ${n.name.text} on ${n.expression.text}`);
  });
  const sorted = [...names].sort();
  if (JSON.stringify(sorted) !== JSON.stringify([...ACTION_EXPORTS].sort())) v.push(`the action file exports ${JSON.stringify(sorted)}, not exactly ${JSON.stringify([...ACTION_EXPORTS].sort())}`);
  return v;
}

/** Every rule that a group file's source breaks (empty = clean). `rel` is the path relative to apps/web. */
export function scanGroupSource(rel: string, source: string): string[] {
  const sf = sourceFile(rel, source);
  const v = new Set<string>();
  const allowedTokens = REQUEST_TOKEN_ALLOW[rel] ?? [];
  const token = (name: string) => {
    if (!allowedTokens.includes(name)) v.add(`request or storage token ${name}`);
  };
  const inAppGroup = rel.startsWith("app/group/");
  const allowedProps = ["children", ...(PAGE_PROP_ALLOW[rel] ?? [])];
  const takesOnlyChildren = (ps: ts.NodeArray<ts.ParameterDeclaration>) => ps.length === 0 || (ps.length === 1 && ts.isObjectBindingPattern(ps[0]?.name as ts.BindingName) && (ps[0]?.name as ts.ObjectBindingPattern).elements.every((e) => !e.dotDotDotToken && ts.isIdentifier(e.name) && allowedProps.includes(e.name.text) && !e.propertyName));
  /** The function a default export names (declared in this file); one that is not declared here cannot be read, so it fails. */
  const checkNamedDefault = (name: string) => {
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name) {
        if (!takesOnlyChildren(st.parameters)) v.add("a page or layout under app/group takes more than children");
        return;
      }
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
            if (!takesOnlyChildren(d.initializer.parameters)) v.add("a page or layout under app/group takes more than children");
            return;
          }
        }
      }
    }
    v.add("a default export under app/group that is not a function declared in the file");
  };
  // The local names under which this file imports a PUBLIC reader of lib/group-home (other names from there fail the import allow-list on their own).
  const aliases = new Map<string, string>(rel === FANOUT_FILE ? [] : [...groupHomeAliases(sf)].filter(([, imported]) => Object.hasOwn(GROUP_HOME_PUBLIC, imported)));
  walkNodes(sf, (n) => {
    if (ts.isIdentifier(n)) {
      const t = n.text;
      // A public reader (under any local name) may only be the callee of a direct call: no alias, `.call/.apply/.bind`, passing it on or exporting it.
      if (aliases.has(t) && !ts.isImportSpecifier(n.parent) && !ts.isExportSpecifier(n.parent) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) v.add(`a public group-home reader (${aliases.get(t)}) used other than as the callee of a direct call`);
      if ((REQUEST_IDENTIFIERS as readonly string[]).includes(t)) token(t);
      if (/^formdata$/i.test(t)) token("formData");
      if (rel !== FANOUT_FILE && FANOUT_ONLY_IDENTIFIERS.includes(t)) v.add(`${t} outside the fan-out file`);
      if (t === "eval" && ts.isCallExpression(n.parent) && n.parent.expression === n) v.add("eval");
      if (t === "Function" && ((ts.isNewExpression(n.parent) || ts.isCallExpression(n.parent)) && n.parent.expression === n)) v.add("new Function / Function(");
      if (inAppGroup && t === "props") v.add("a page or layout under app/group touches props");
      if (t === "Reflect") v.add("Reflect");
      if (t === "globalThis" || t === "fetch") {
        if (!FETCH_ALLOW.includes(rel)) v.add("fetch / globalThis");
      }
      if (COMPANY_OPENER_NAMES.has(t) && !COMPANY_OPENER_ALLOW.includes(rel)) v.add("opens a company (requireLane/requireRole/getLaneClient)");
      if (t === "unstable_cache" || t === "revalidateTag" || t === "revalidatePath" || t === "cacheTag") v.add("Next cache API");
      if (t === "location" && n.parent && ((ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n) || (ts.isElementAccessExpression(n.parent) && n.parent.expression === n))) token("location");
    }
    if (ts.isStringLiteralLike(n) && COMPANY_OPENER_NAMES.has(n.text) && !COMPANY_OPENER_ALLOW.includes(rel) && !ts.isImportDeclaration(n.parent)) v.add("opens a company (requireLane/requireRole/getLaneClient)");
    if (ts.isPropertyAccessExpression(n)) {
      const name = n.name.text;
      const owner = ts.isIdentifier(n.expression) ? n.expression.text : null;
      if (DB_NAMES.has(name) && !(owner !== null && NOT_DB_OWNER.has(owner))) v.add("direct database access (.rpc/.from/.schema)");
      if (owner !== null && DB_NAMES.has(owner) && (name === "call" || name === "apply" || name === "bind")) v.add("call/apply/bind on rpc/from/schema");
      if (owner !== null && /^(?:window|document|globalThis|self)$/.test(owner) && name === "location") token("window.location");
      if (owner === "document" && name === "cookie") token("document.cookie");
    }
    if (ts.isElementAccessExpression(n)) {
      const lit = strLike(n.argumentExpression);
      if (lit !== null && (DB_NAMES.has(lit) || lit === "fetch")) v.add(lit === "fetch" ? "fetch / globalThis" : "bracket access to from/rpc/schema");
      else if (isConcat(n.argumentExpression)) v.add("computed member name built by concatenation");
      if (ts.isIdentifier(n.expression) && n.expression.text === "document" && lit === "cookie") token("document.cookie");
    }
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      const name = n.propertyName && ts.isIdentifier(n.propertyName) ? n.propertyName.text : ts.isIdentifier(n.name) ? n.name.text : "";
      if (DB_NAMES.has(name)) v.add("destructuring of rpc/from/schema");
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isObjectLiteralExpression(n.left)) {
      for (const p of n.left.properties) if (p.name && ts.isIdentifier(p.name) && DB_NAMES.has(p.name.text)) v.add("destructuring of rpc/from/schema");
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "Object" && /^(?:values|entries|keys|getOwnPropertyNames|getOwnPropertyDescriptors?)$/.test(callee.name.text) && /guards|client|deps|lane/i.test(n.arguments[0]?.getText(sf) ?? "")) v.add("enumerates a guards, client or deps object");
      // Calls of the public group-home functions with their own arguments only (no extra argument, no spread); aliases of the import are followed.
      if (rel !== FANOUT_FILE && ts.isIdentifier(callee)) {
        const imported = aliases.get(callee.text);
        const max = imported !== undefined ? GROUP_HOME_PUBLIC[imported] : undefined;
        if (max !== undefined && n.arguments.length > max) v.add(`${imported} called with more than ${max} argument(s)`);
        if (max !== undefined && n.arguments.some((a) => ts.isSpreadElement(a))) v.add(`${imported} called with a spread argument`);
      }
      if (ts.isIdentifier(callee) && callee.text === "cookies") token("cookies(");
      if (ts.isIdentifier(callee) && callee.text === "headers") token("headers(");
      const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const first = strLike(n.arguments[0]) ?? (n.arguments[0] && ts.isTemplateExpression(n.arguments[0]) ? n.arguments[0].getText(sf) : null);
      if (["cache", "setItem", "getItem", "removeItem", "cacheKey", "key"].includes(calleeName) && first !== null && /group/i.test(first)) v.add("a key containing group");
      if (calleeName === "cache" && strLike(n.arguments[0]) !== null) v.add("string cache key");
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "console") {
        const args = [...n.arguments];
        // The mandated `[group]` prefix is the only place the word may appear.
        const text = args.map((a) => a.getText(sf)).join(", ").replace(/^\s*[`"']\[group\]/, "`");
        if (/group/i.test(text)) v.add("log line with the word group");
        if (/\.name\b|\bname\b|\bsetting\s*[.[]|\.lanes\b|subject|sender|title|\.message\b/.test(text)) v.add("log line with a name, setting or text");
      }
    }
    // A page or layout (default export) under app/group takes nothing but `children`: `export default function`, `export default <arrow>`, `export default P` and `export { P as default }`.
    if (inAppGroup && ts.isFunctionDeclaration(n) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) && !takesOnlyChildren(n.parameters)) v.add("a page or layout under app/group takes more than children");
    if (inAppGroup && ts.isExportAssignment(n) && !n.isExportEquals) {
      const e = n.expression;
      if ((ts.isArrowFunction(e) || ts.isFunctionExpression(e)) && !takesOnlyChildren(e.parameters)) v.add("a page or layout under app/group takes more than children");
      if (ts.isIdentifier(e)) checkNamedDefault(e.text);
    }
    if (inAppGroup && ts.isExportDeclaration(n) && !n.moduleSpecifier && n.exportClause && ts.isNamedExports(n.exportClause)) {
      for (const e of n.exportClause.elements) if (e.name.text === "default") checkNamedDefault((e.propertyName ?? e.name).text);
    }
    if (inAppGroup && ts.isExportDeclaration(n) && n.moduleSpecifier && n.exportClause && ts.isNamedExports(n.exportClause) && n.exportClause.elements.some((e) => e.name.text === "default")) v.add("a page or layout under app/group is re-exported from elsewhere");
    if (ts.isExpressionStatement(n) && ts.isStringLiteral(n.expression) && n.expression.text === "use server" && rel !== ACTION_FILE) v.add("use server");
    // Nothing is re-exported from lib/group-home (`export { x } from`, `export * from`, import-then-export): a re-export is a second door to a reader the call rules cannot see.
    if (rel !== FANOUT_FILE && ts.isExportDeclaration(n) && !n.isTypeOnly && !(n.exportClause && ts.isNamedExports(n.exportClause) && n.exportClause.elements.every((e) => e.isTypeOnly))) {
      if (n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
        const local = resolveSpecifier(rel, n.moduleSpecifier.text);
        if (local !== null && isGroupHomeModule(local)) v.add("re-export from lib/group-home");
      } else if (n.exportClause && ts.isNamedExports(n.exportClause) && n.exportClause.elements.some((e) => !e.isTypeOnly && aliases.has((e.propertyName ?? e.name).text))) v.add("re-export of an import from lib/group-home");
    }
  });
  const { imports, computed } = importsOf(sf);
  for (const c of computed) v.add(c);
  for (const i of imports) {
    // T-323: the pattern `-actions` stays banned for every specifier; the one file ACTION_FILE may be imported (by the importers of ACTION_REACH_ALLOW only: importViolations says which names).
    const local = resolveSpecifier(rel, i.spec);
    const toAction = local !== null && isActionFile(local) && ACTION_REACH_ALLOW[rel] !== undefined;
    if ((!toAction && BANNED_IMPORT.test(i.spec)) || AI_OR_CONNECTOR_IMPORT.test(i.spec) || (i.typeOnly === false && /^@supabase\//.test(i.spec))) v.add(`banned import ${i.spec}`);
  }
  for (const m of importViolations(rel, source)) v.add(m);
  if (rel === ACTION_FILE) for (const m of actionFileViolations(sf)) v.add(m);
  else if (startsWithUseServer(source)) v.add("use server");
  return [...v];
}

const EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
const isTest = (n: string) => /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(n);
/** Whether a path relative to apps/web is a group file: anything under app/group, or any file below lib or components with `group` at the start of a file OR directory name. */
export function isGroupPath(rel: string): boolean {
  const parts = rel.split("/");
  if (!EXT.test(rel) || isTest(parts[parts.length - 1] ?? "")) return false;
  if (rel.startsWith("app/group/")) return true;
  if (EXTRA_GROUP_FILES.includes(rel)) return true;
  if (parts[0] !== "lib" && parts[0] !== "components") return false;
  return parts.slice(1).some((p) => p.startsWith("group"));
}
/** Rules about a group file's path alone (a route handler under app/group). */
export function pathViolations(rel: string): string[] {
  return rel.startsWith("app/group/") && /(^|\/)route\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(rel) ? ["route handler under app/group"] : [];
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? walk(f) : [f];
  });
}
const rels = (dir: string) => walk(join(WEB, dir)).map((f) => relative(WEB, f).split(sep).join("/"));
const groupFiles = [...rels("lib"), ...rels("components"), ...rels("app/group")].filter((r) => isGroupPath(r) || r.startsWith("app/group/"));

// ---------------------------------------------------------------- tests of the scanner itself

describe("the scanner catches each known evasion", () => {
  /** [name, path, source, the message this sample must produce (S3: a sample caught only by another rule proves nothing)]. Without a message the sample only has to be caught. */
  const BAD: [string, string, string, string?][] = [
    ["useParams()", "lib/group-x.ts", 'import { useParams } from "next/navigation";\nexport const f = () => useParams();'],
    ["usePathname()", "components/group-x.tsx", '"use client";\nimport { usePathname } from "next/navigation";\nexport const f = () => usePathname();'],
    ["(await headers()).get", "lib/group-x.ts", 'import { headers } from "next/headers";\nexport const f = async () => (await headers()).get("x-lane");'],
    ["an aliased cookies import", "lib/group-x.ts", 'import { cookies as c } from "next/headers";\nexport const f = async () => (await c()).get("lane");'],
    ["a route.ts POST", "app/group/api/route.ts", "export async function POST() { return new Response(); }"],
    ["an imported news-actions", "app/group/page.tsx", 'import { refresh } from "../[laneId]/news-actions";\nexport default refresh;'],
    ['client["from"]("t")', "lib/group-x.ts", 'export const f = (client: any) => client["from"]("t");'],
    ["a computed dynamic import", "lib/group-x.ts", 'export const f = (n: string) => import("./" + n);'],
    ["a call hidden by a comment marker inside a string", "lib/group-x.ts", 'const s = "/*";\nexport const f = (client: any) => client.from("t");\nconst t = "*/";'],
    ["a call hidden by a marker inside a template expression", "lib/group-x.ts", 'export const f = (client: any) => `/* ${client.rpc("x")} */`;'],
    ["a file in components/group/x.tsx", "components/group/x.tsx", 'export const X = (c: any) => c.from("t");'],
    ["searchParams as a prop", "app/group/page.tsx", "export default async function P({ searchParams }: { searchParams: Promise<unknown> }) { return null; }"],
    ["params as a prop", "app/group/page.tsx", "export default async function P({ params }: { params: Promise<unknown> }) { return null; }"],
    ["a server action", "app/group/x.ts", '"use server";\nexport async function a() {}'],
    ["the lane router import", "lib/group-x.ts", 'import { getLaneClient } from "@nichols/core/lane-router";'],
    ["a company opener", "lib/group-x.ts", "export const f = (g: any) => g.requireLane('AA');"],
    ["a log line with a multi-argument call and a name", "lib/group-x.ts", "console.warn(`x ${a(b)}`, group.name);"],
    ["a string cache key with group", "lib/group-x.ts", 'import { cache } from "react";\nexport const f = cache("group-lanes");'],
    ["a storage key with group", "lib/group-x.ts", 'export const f = () => window.localStorage.setItem("group-open", "1");'],
    ["document.cookie", "lib/group-x.ts", "export const f = () => document.cookie;"],
    // T-308 step 0: one bad sample per rule that had none, and the new rules.
    ["nextUrl", "lib/group-x.ts", "export const f = (r: any) => r.nextUrl.pathname;"],
    ["window.location", "lib/group-x.ts", "export const f = () => window.location.pathname;"],
    ["a bare location.pathname", "lib/group-x.ts", "export const f = () => location.pathname;"],
    ["document.location", "lib/group-x.ts", "export const f = () => document.location;"],
    ["formData", "lib/group-x.ts", "export const f = (r: any) => r.formData();"],
    ["FormData", "lib/group-x.ts", "export const f = (r: Request) => new FormData();"],
    ["sessionStorage", "lib/group-x.ts", 'export const f = () => sessionStorage.getItem("a");'],
    ["localStorage", "lib/group-x.ts", 'export const f = () => localStorage.getItem("a");'],
    ["useSearchParams", "lib/group-x.ts", 'import { useSearchParams } from "next/navigation";\nexport const f = () => useSearchParams();'],
    ["useSelectedLayoutSegment", "lib/group-x.ts", 'import { useSelectedLayoutSegments } from "next/navigation";\nexport const f = () => useSelectedLayoutSegments();'],
    ["a computed require()", "lib/group-x.ts", "export const f = (n: string) => require(n);"],
    ["unstable_cache", "lib/group-x.ts", 'import { unstable_cache } from "next/cache";\nexport const f = unstable_cache(async () => 1);'],
    ["revalidatePath", "lib/group-x.ts", 'import { revalidatePath } from "next/cache";\nexport const f = () => revalidatePath("/");'],
    ["revalidateTag", "lib/group-x.ts", 'import { revalidateTag } from "next/cache";\nexport const f = () => revalidateTag("t");'],
    ["cacheTag", "lib/group-x.ts", 'import { cacheTag } from "next/cache";\nexport const f = () => cacheTag("t");'],
    ['client["rpc"]', "lib/group-x.ts", 'export const f = (c: any) => c["rpc"]("x");'],
    ['client["schema"]', "lib/group-x.ts", 'export const f = (c: any) => c["schema"]("core");'],
    ["a log line containing group", "lib/group-x.ts", 'export const f = () => console.warn("[group] x", "group failed");'],
    ["a log line with a subject", "lib/group-x.ts", "export const f = (m: any) => console.warn(`[group] failed ${m.subject}`);"],
    ["a property taken without a call", "lib/group-x.ts", "export const f = (c: any) => c.from;"],
    ["a property taken with optional chaining", "lib/group-x.ts", 'export const f = (c: any) => c?.rpc("x");'],
    ["a property on a new line", "lib/group-x.ts", 'export const f = (c: any) => c\n  .schema("core");'],
    ["destructured from", "lib/group-x.ts", "export const f = (c: any) => { const { from } = c; return from; };"],
    ["destructured rpc with an alias", "lib/group-x.ts", "export const f = (c: any) => { const { rpc: r, other } = c; return r; };"],
    ["destructured schema from a call", "lib/group-x.ts", "export const f = (c: any) => { const { schema } = c.get(); return schema; };"],
    ["from.call", "lib/group-x.ts", "export const f = (from: any, c: any) => from.call(c, 't');"],
    ["rpc.apply", "lib/group-x.ts", "export const f = (rpc: any, c: any) => rpc.apply(c, []);"],
    ["schema.bind", "lib/group-x.ts", "export const f = (schema: any, c: any) => schema.bind(c);"],
    ["Reflect.get", "lib/group-x.ts", 'export const f = (c: object) => Reflect.get(c, "x");'],
    ["Reflect.apply", "lib/group-x.ts", "export const f = (fn: () => void) => Reflect.apply(fn, null, []);"],
    ['g["require" + "Lane"]', "lib/group-x.ts", 'export const f = (g: any) => g["require" + "Lane"]("AA");'],
    ["a template computed member", "lib/group-x.ts", "export const f = (g: any, k: string) => g[`require${k}`]('AA');"],
    ["a variable plus a string member", "lib/group-x.ts", 'export const f = (g: any, k: string) => g[k + "Lane"]("AA");'],
    ["fetch(", "lib/group-x.ts", 'export const f = () => fetch("/x");'],
    ["window.fetch", "lib/group-x.ts", 'export const f = () => window.fetch("/x");'],
    ['globalThis["fetch"]', "lib/group-x.ts", 'export const f = () => globalThis["fetch"]("/x");'],
    ["globalThis.fetch", "lib/group-x.ts", 'export const f = () => globalThis.fetch("/x");'],
    ["a fetch alias", "lib/group-x.ts", "export const f = fetch;"],
    ["getLaneJobClient", "lib/group-x.ts", "export const f = (g: any) => g.getLaneJobClient('AA');"],
    ["requireRole", "lib/group-x.ts", "export const f = (g: any) => g.requireRole('AA', ['owner']);"],
    ["importing a per-company loader outside the fan-out file", "components/group-x.tsx", 'import { briefingFor } from "@/lib/briefing";\nexport const X = () => briefingFor;'],
    ["importing waitingCount", "lib/group-merge.ts", 'import { waitingCount } from "./approvals";\nexport const f = waitingCount;'],
    // Review of T-308 to T-310: what the text scanner passed.
    ["a supabase client import", "lib/group-x.ts", 'import { createClient } from "@supabase/supabase-js";\nexport const c = createClient;'],
    ["a supabase ssr import", "lib/group-x.ts", 'import { createServerClient } from "@supabase/ssr";\nexport const c = createServerClient;'],
    ["Object.values(props) in a page", "app/group/page.tsx", "export default async function P(props: any) { return Object.values(props); }"],
    ["props.params in a page", "app/group/page.tsx", "export default async function P(props: { params: Promise<unknown> }) { return props.params; }"],
    ["props spread into another component", "app/group/layout.tsx", "export default function L(props: any) { return <Inner {...props} />; }"],
    ["a page that takes more than children", "app/group/layout.tsx", "export default function L({ children, other }: { children: unknown; other: unknown }) { return other; }"],
    ["a default arrow page taking an argument", "app/group/x/page.tsx", "export default async (a: unknown) => a;"],
    ["a helper import that queries without a lane filter", "components/group-x.tsx", 'import { allMessages } from "@/lib/inbox-all";\nexport const X = allMessages;'],
    ["an import of a non-allowed name from a neighbour", "components/group-x.tsx", 'import { ReplyAction } from "@/components/attention-rows";\nexport const X = ReplyAction;'],
    ["a default import from a non-listed module", "components/group-x.tsx", 'import Thing from "@/components/thing";\nexport const X = Thing;'],
    ["a hard-coded lane on a company opener outside the fan-out file", "lib/group-page.ts", 'export const f = async (g: any) => g.requireLane("PKG");'],
    ["the opener name as a string key", "lib/group-x.ts", 'export const f = (g: any) => g["requireLane"]("AA");'],
    ["a loader imported by a component", "components/group-x.tsx", 'import { waitingCount } from "@/lib/approvals";\nexport const X = waitingCount;'],
    ["a dynamic import of a write module", "lib/group-x.ts", 'export const f = () => import("@/components/reply-drawer");'],
    // T-311 A2 (review M1): a group file may not reach into the fan-out file beyond its public readers.
    ["importing realDeps from lib/group-home", "components/group-x.tsx", 'import { realDeps } from "@/lib/group-home";\nexport const f = async () => realDeps.homeFinanceFor(await realDeps.guards(), "NC");', "realDeps outside the fan-out file"],
    ["importing perLane from lib/group-home", "components/group-x.tsx", 'import { perLane } from "@/lib/group-home";\nexport const f = (group: any) => perLane({ members: group.lanes }, "s", async () => ({ state: "hidden" }));', "perLane outside the fan-out file"],
    ["a third argument (deps override) to readBriefings", "app/group/page.tsx", 'import { readBriefings } from "@/lib/group-home";\nexport default async function P() { return readBriefings(g, new Date(), { laneGate: async () => ({}) } as any); }', "readBriefings called with more than 2 argument(s)"],
    ["a deps argument to readApprovals", "app/group/page.tsx", 'import { readApprovals } from "@/lib/group-home";\nexport default async function P() { return readApprovals(g, d); }', "readApprovals called with more than 1 argument(s)"],
    ["a deps argument to readApprovals through an alias", "app/group/page.tsx", 'import { readApprovals as rf } from "@/lib/group-home";\nexport default async function P() { return rf(g, d); }', "readApprovals called with more than 1 argument(s)"],
    ["a second argument to groupFirstName", "components/group-greeting.tsx", 'import { groupFirstName } from "@/lib/group-home";\nexport const f = (m: any, d: any) => groupFirstName({ members: m }, d);', "groupFirstName called with more than 1 argument(s)"],
    ["an import * of lib/group-home", "components/group-x.tsx", 'import * as home from "@/lib/group-home";\nexport const f = home;'],
    ["the identifier realDeps used from a relative import", "lib/group-x.ts", 'import { realDeps } from "./group-home";\nexport const f = realDeps;', "realDeps outside the fan-out file"],
    // T-311 review fixes. S1: a public reader is only ever the callee of a direct call, with no spread, and is never re-exported (what it is GIVEN is checked at run time: lib/group-home.test.ts).
    ["an alias of a public reader", "app/group/page.tsx", 'import { readApprovals } from "@/lib/group-home";\nconst rf = readApprovals;\nexport default async function P() { return rf(g, d); }', "a public group-home reader (readApprovals) used other than as the callee of a direct call"],
    ["readApprovals.call", "app/group/page.tsx", 'import { readApprovals } from "@/lib/group-home";\nexport default async function P() { return readApprovals.call(null, g, d); }', "a public group-home reader (readApprovals) used other than as the callee of a direct call"],
    ["readBriefings.apply", "app/group/page.tsx", 'import { readBriefings } from "@/lib/group-home";\nexport default async function P() { return readBriefings.apply(null, [g, new Date(), d]); }', "a public group-home reader (readBriefings) used other than as the callee of a direct call"],
    ["readApprovals.bind", "app/group/page.tsx", 'import { readApprovals } from "@/lib/group-home";\nexport default async function P() { return readApprovals.bind(null, g)(); }', "a public group-home reader (readApprovals) used other than as the callee of a direct call"],
    ["a public reader passed on", "app/group/page.tsx", 'import { readApprovals } from "@/lib/group-home";\nexport default async function P() { return [g].map(readApprovals); }', "a public group-home reader (readApprovals) used other than as the callee of a direct call"],
    ["a public reader passed on under an alias", "app/group/page.tsx", 'import { groupFirstName as first } from "@/lib/group-home";\nexport default async function P() { return [g].map(first); }', "a public group-home reader (groupFirstName) used other than as the callee of a direct call"],
    ["a spread argument in a call of readApprovals", "app/group/page.tsx", 'import { readApprovals } from "@/lib/group-home";\nexport default async function P() { return readApprovals(...a); }', "readApprovals called with a spread argument"],
    ["a spread argument in a call of readBriefings through an alias", "app/group/page.tsx", 'import { readBriefings as rb } from "@/lib/group-home";\nexport default async function P() { return rb(...a); }', "readBriefings called with a spread argument"],
    ["export { x as y } from lib/group-home", "components/group-x.tsx", 'export { readApprovals as rf } from "@/lib/group-home";', "re-export from lib/group-home"],
    ["export * from lib/group-home", "components/group-x.tsx", 'export * from "@/lib/group-home";', "re-export from lib/group-home"],
    ["export * from a relative lib/group-home", "lib/group-x.ts", 'export * from "./group-home";', "re-export from lib/group-home"],
    ["import then export a public reader", "components/group-x.tsx", 'import { readApprovals } from "@/lib/group-home";\nexport { readApprovals as rf };', "re-export of an import from lib/group-home"],
    ["import then export a public reader by name", "components/group-x.tsx", 'import { readApprovals } from "@/lib/group-home";\nexport { readApprovals };', "re-export of an import from lib/group-home"],
    ["the internal form readBriefingsWith", "components/group-x.tsx", 'import { readBriefingsWith } from "@/lib/group-home";\nexport const f = (g: any, d: any) => readBriefingsWith(g, new Date(), d);', "readBriefingsWith outside the fan-out file"],
    ["the internal form groupFirstNameWith", "components/group-x.tsx", 'import { groupFirstNameWith } from "@/lib/group-home";\nexport const f = (g: any, d: any) => groupFirstNameWith(g, d);', "groupFirstNameWith outside the fan-out file"],
    ["the internal form readApprovalsWith", "lib/group-x.ts", 'import { readApprovalsWith } from "./group-home";\nexport const f = readApprovalsWith;', "readApprovalsWith outside the fan-out file"],
    // S2.
    ["a lookalike owner of .from (name ending in Array)", "lib/group-x.ts", 'export const f = (dbArray: any) => dbArray.from("messages");', "direct database access (.rpc/.from/.schema)"],
    ["a lookalike owner of .from (a typed array that is not a built-in)", "lib/group-x.ts", 'export const f = (RowArray: any) => RowArray.from("messages");', "direct database access (.rpc/.from/.schema)"],
    ["guards imported by an access file that is not the access check", "lib/group-lanes.ts", 'import { guards } from "./guards";\nexport const f = guards;', "import not on the allow-list: ./guards"],
    ["guards imported by the setting reader", "lib/group-setting.ts", 'import { guards } from "@/lib/guards";\nexport const f = guards;', "import not on the allow-list: @/lib/guards"],
    ["destructuring assignment of from", "lib/group-x.ts", "export const f = (c: any) => { let from: any; ({ from } = c); return from; };", "destructuring of rpc/from/schema"],
    ["destructuring assignment of rpc with an alias", "lib/group-x.ts", "export const f = (c: any) => { let r: any; ({ rpc: r } = c); return r; };", "destructuring of rpc/from/schema"],
    ["location[...] element access", "lib/group-x.ts", 'export const f = () => location["pathname"];', "request or storage token location"],
    ["document[\"cookie\"] element access", "lib/group-x.ts", 'export const f = () => document["cookie"];', "request or storage token document.cookie"],
    ["settled with a second argument", "app/group/page.tsx", 'import { settled } from "@/lib/group-home";\nexport default async function P() { return settled(a, b); }', "settled called with more than 1 argument(s)"],
    ["settled with a spread", "app/group/page.tsx", 'import { settled } from "@/lib/group-home";\nexport default async function P() { return settled(...a); }', "settled called with a spread argument"],
    // T-311 A3
    ["importing a group test file", "components/group-x.tsx", 'import { helper } from "./group-y.test";\nexport const X = helper;'],
    ["importing a group spec file", "components/group-x.tsx", 'import { helper } from "./group-y.spec";\nexport const X = helper;'],
    ["importing a group file with an extension the scan does not read", "components/group-x.tsx", 'import data from "./group-y.json";\nexport const X = data;'],
    ["eval", "lib/group-x.ts", "export const f = (s: string) => eval(s);"],
    ["new Function", "lib/group-x.ts", 'export const f = (s: string) => new Function("a", s);'],
    ["Function(", "lib/group-x.ts", 'export const f = (s: string) => Function("a", s);'],
    ["Object.values on a guards object", "lib/group-x.ts", "export const f = (guards: any) => Object.values(guards);"],
    ["Object.entries on a client", "lib/group-x.ts", "export const f = (client: any) => Object.entries(client);"],
    ["Object.getOwnPropertyNames on deps", "lib/group-x.ts", "export const f = (deps: any) => Object.getOwnPropertyNames(deps);"],
    ["export default P taking props", "app/group/page.tsx", "async function P(props: any) { return props; }\nexport default P;"],
    ["export default P taking searchParams", "app/group/page.tsx", "async function P({ searchParams }: any) { return searchParams; }\nexport default P;"],
    ["export { P as default } taking an argument", "app/group/page.tsx", "async function P(a: unknown) { return a; }\nexport { P as default };"],
    ["export default of a const arrow taking an argument", "app/group/page.tsx", "const P = async (a: unknown) => a;\nexport default P;"],
    ["export default of an imported page", "app/group/page.tsx", 'import P from "@/components/shell";\nexport default P;', "a default export under app/group that is not a function declared in the file"],
    ["a page re-exported from elsewhere", "app/group/page.tsx", 'export { Shell as default } from "@/components/shell";'],
    // T-311 B3: the AI and write-module imports the 13.3 scan names, one sample each.
    ["an AI package import", "lib/group-x.ts", 'import { runModel } from "@nichols/ai";\nexport const f = runModel;'],
    ["an AI package subpath import", "components/group-x.tsx", 'import { x } from "@nichols/ai/tools";\nexport const X = x;'],
    ["the Anthropic SDK", "lib/group-x.ts", 'import Anthropic from "@anthropic-ai/sdk";\nexport const f = new Anthropic();'],
    ["an OpenAI client", "lib/group-x.ts", 'import OpenAI from "openai";\nexport const f = new OpenAI();'],
    ["a connector import", "lib/group-x.ts", `import { listMessages } from "${GOOGLE_ENTRY}";\nexport const f = listMessages;`],
    ["the lane router subpath", "lib/group-x.ts", 'import { getLaneJobClient } from "@nichols/core/lane-router/jobs";\nexport const f = getLaneJobClient;'],
    ["the briefing actions", "components/group-x.tsx", 'import { runBriefing } from "@/app/[laneId]/briefing-actions";\nexport const X = runBriefing;'],
    ["the briefing auto-run component", "components/group-x.tsx", 'import { BriefingAuto } from "./briefing-auto";\nexport const X = BriefingAuto;'],
    // The old text scanner could be fooled; the parser cannot.
    ["a database call after a regex literal containing //", "lib/group-x.ts", 'const re = /a\\/\\//; const u = /https?:\\/\\//;\nexport const f = (c: any) => c.from("t"); // x'],
    ["a database call hidden behind JSX text with //", "components/group-x.tsx", 'export const X = (c: any) => <p>see http://x /* y</p>;\nexport const g = (c: any) => c.rpc("x");\n/* z */'],
    // T-312 / T-315: the one page that reads the address reads nothing else, and no other page reads it.
    ["the Calendar page taking params", "app/group/calendar/page.tsx", "export default async function P({ params }: { params: Promise<unknown> }) { return params; }"],
    ["the Calendar page taking props", "app/group/calendar/page.tsx", "export default async function P(props: any) { return props.searchParams; }"],
    ["the Calendar page taking searchParams AND children", "app/group/calendar/page.tsx", "export default async function P({ searchParams, children }: any) { return children; }\nexport const x = (n: any) => n;\nexport const y = ({ params }: any) => params;", "request or storage token params"],
    ["the Calendar page reading headers", "app/group/calendar/page.tsx", 'import { headers } from "next/headers";\nexport default async function P({ searchParams }: any) { return (await headers()).get("x"); }'],
    ["the Messages page taking searchParams", "app/group/contacts/page.tsx", "export default async function P({ searchParams }: { searchParams: Promise<unknown> }) { return searchParams; }", "a page or layout under app/group takes more than children"],
    ["a group component taking the address", "components/group-calendar-page.tsx", "export const C = ({ searchParams }: any) => searchParams;", "request or storage token searchParams"],
    ["a Teams loader imported by a component", "components/group-x.tsx", 'import { loadChatLists } from "@/lib/teams-chats";\nexport const X = loadChatLists;'],
    ["calendarFor imported by a component", "components/group-x.tsx", 'import { calendarFor } from "@/lib/calendar-page";\nexport const X = calendarFor;'],
    ["a Teams connector entry imported by a group file", "lib/group-x.ts", 'import { listChats } from "@nichols/connectors/teams-reader";\nexport const f = listChats;', "banned import @nichols/connectors/teams-reader"],
    ["the internal form readCalendarsWith", "components/group-x.tsx", 'import { readCalendarsWith } from "@/lib/group-home";\nexport const f = (g: any, q: any, d: any) => readCalendarsWith(g, q, d);', "readCalendarsWith outside the fan-out file"],
    ["the internal form readMessagesWith", "components/group-x.tsx", 'import { readMessagesWith } from "@/lib/group-home";\nexport const f = (g: any, d: any) => readMessagesWith(g, d);', "readMessagesWith outside the fan-out file"],
    ["the internal form readGroupModulesWith", "app/group/layout.tsx", 'import { readGroupModulesWith } from "@/lib/group-home";\nexport default function L() { return readGroupModulesWith(g, d); }', "readGroupModulesWith outside the fan-out file"],
    ["a deps argument to readCalendars", "app/group/calendar/page.tsx", 'import { readCalendars } from "@/lib/group-home";\nexport default async function P({ searchParams }: any) { return readCalendars(g, await searchParams, d); }', "readCalendars called with more than 2 argument(s)"],
    ["a deps argument to readMessages", "app/group/messages/page.tsx", 'import { readMessages } from "@/lib/group-home";\nexport default async function P() { return readMessages(g, d); }', "readMessages called with more than 1 argument(s)"],
    ["readMessages passed on", "app/group/messages/page.tsx", 'import { readMessages } from "@/lib/group-home";\nexport default async function P() { return [g].map(readMessages); }', "a public group-home reader (readMessages) used other than as the callee of a direct call"],
    ["an opener in the Messages component", "components/group-messages-page.tsx", "export const f = (g: any) => g.requireLane('AA');", "opens a company (requireLane/requireRole/getLaneClient)"],
    ["a fetch in the Messages component", "components/group-messages-page.tsx", 'export const f = () => fetch("https://graph.example.test/chats");', "fetch / globalThis"],
    // T-313 / T-314: Inbox reads `searchParams` (its reader keeps filter, view and the members' cursor keys), Finance reads `searchParams` (period); neither takes anything else, and no other page or component does.
    ["the Inbox page taking params", "app/group/inbox/page.tsx", "export default async function P({ params }: { params: Promise<unknown> }) { return params; }"],
    ["the Inbox page taking props", "app/group/inbox/page.tsx", "export default async function P(props: any) { return props.searchParams; }"],
    ["the Inbox page reading cookies", "app/group/inbox/page.tsx", 'import { cookies } from "next/headers";\nexport default async function P({ searchParams }: any) { return (await cookies()).get("x"); }'],
    ["the Finance page taking params", "app/group/finance/page.tsx", "export default async function P({ params }: { params: Promise<unknown> }) { return params; }"],
    ["a group Inbox component taking the address", "components/group-inbox-page.tsx", "export const C = ({ searchParams }: any) => searchParams;", "request or storage token searchParams"],
    ["a group Finance component taking the address", "components/group-finance-page.tsx", "export const C = ({ searchParams }: any) => searchParams;", "request or storage token searchParams"],
    ["the Contacts page taking searchParams", "app/group/contacts/page.tsx", "export default async function P({ searchParams }: any) { return searchParams; }", "a page or layout under app/group takes more than children"],
    ["the message reader imported by a component", "components/group-x.tsx", 'import { messageFor } from "@/lib/inbox";\nexport const X = messageFor;'],
    ["inboxFor imported by a page", "app/group/inbox/page.tsx", 'import { inboxFor } from "@/lib/inbox";\nexport default async function P({ searchParams }: any) { return inboxFor(searchParams); }'],
    ["the internal form readInboxWith", "components/group-x.tsx", 'import { readInboxWith } from "@/lib/group-home";\nexport const f = (g: any, q: any, d: any) => readInboxWith(g, q, d);', "readInboxWith outside the fan-out file"],
    ["the internal form readFinancePageWith", "components/group-x.tsx", 'import { readFinancePageWith } from "@/lib/group-home";\nexport const f = (g: any, q: any, d: any) => readFinancePageWith(g, q, d);', "readFinancePageWith outside the fan-out file"],
    // T-322: the combined summary reads. The run (model call, claims, saves) is never reached from a group file; the internal form and a deps argument are refused like every other reader's.
    ["the internal form readCombinedWith", "components/group-x.tsx", 'import { readCombinedWith } from "@/lib/group-home";\nexport const f = (g: any, d: any) => readCombinedWith(g, d);', "readCombinedWith outside the fan-out file"],
    ["a deps argument to readCombined", "app/group/page.tsx", 'import { readCombined } from "@/lib/group-home";\nexport default async function P() { return readCombined(g, d); }', "readCombined called with more than 1 argument(s)"],
    ["readCombined passed on", "app/group/page.tsx", 'import { readCombined } from "@/lib/group-home";\nexport default async function P() { return [g].map(readCombined); }', "a public group-home reader (readCombined) used other than as the callee of a direct call"],
    ["the combined run imported by a group file", "lib/group-x.ts", 'import { runCombinedSummary } from "./combined-summary-run";\nexport const f = runCombinedSummary;'],
    ["a deps argument to readInbox", "app/group/inbox/page.tsx", 'import { readInbox } from "@/lib/group-home";\nexport default async function P({ searchParams }: any) { return readInbox(g, await searchParams, d); }', "readInbox called with more than 2 argument(s)"],
    ["a deps argument to readFinancePage", "app/group/finance/page.tsx", 'import { readFinancePage } from "@/lib/group-home";\nexport default async function P({ searchParams }: any) { return readFinancePage(g, await searchParams, d); }', "readFinancePage called with more than 2 argument(s)"],
    ["readInbox passed on", "app/group/inbox/page.tsx", 'import { readInbox } from "@/lib/group-home";\nexport default async function P({ searchParams }: any) { return [g].map(readInbox); }', "a public group-home reader (readInbox) used other than as the callee of a direct call"],
    ["an opener after a regex literal containing /*", "lib/group-x.ts", 'const re = /a\\/*b/;\nexport const f = (g: any) => g.requireLane("AA");'],
  ];
  it.each(BAD)("%s", (_n, rel, source, message) => {
    const found = [...pathViolations(rel), ...(isGroupPath(rel) || rel.startsWith("app/group/") ? scanGroupSource(rel, source) : ["not recognised as a group file"])];
    expect(found.length, `${rel} should be caught`).toBeGreaterThan(0);
    if (message !== undefined) expect(found, `${rel} should be caught by this rule`).toContain(message);
  });

  it("recognises group paths by file or directory name, at any depth, with every code extension", () => {
    for (const p of ["lib/group-a.ts", "lib/group/b.ts", "lib/x/group-c.mjs", "components/group/x.tsx", "components/deep/groupy/y.js", "app/group/page.tsx", "app/group/[...rest]/page.tsx"]) expect(isGroupPath(p), p).toBe(true);
    for (const p of ["lib/groupless.test.ts", "lib/lanes.ts", "components/home.tsx", "lib/group-a.md", "app/[laneId]/page.tsx"]) expect(isGroupPath(p), p).toBe(false);
  });

  it("does not flag clean group code, the mandated log prefix or comments that mention the rules", () => {
    const ok = '// no direct call here, and the directive is not used\n/* nothing to see */\nimport { redirect } from "next/navigation";\nexport const f = () => { console.warn(`[group] section unavailable ${laneId}`, Array.from([1]), Buffer.from("a"), Uint8Array.from([1]), new Float32Array(2)); redirect("/"); };';
    expect(scanGroupSource("lib/group-ok.ts", ok)).toEqual([]);
    // Array.from / Buffer.from / typed-array .from are not database access.
    for (const e of ["Array.from(x)", "Buffer.from(x)", "Uint8Array.from(x)", "BigInt64Array.from(x)", "Array\n  .from(x)"]) expect(scanGroupSource("lib/group-ok.ts", `export const f = (x: any) => ${e};`), e).toEqual([]);
    // type-only and non-loader imports are fine; a literal-keyed array is not a computed member name.
    expect(scanGroupSource("components/group-ok.tsx", 'import type { BriefingView } from "@/lib/briefing";\nimport { x } from "./group-y";\nexport const f = (a: number[]) => [1, 2].map((n) => a[n + 1]);')).toEqual([]);
  });

  it("a page that takes nothing, or only children, passes by every spelling of the default export; the public readers with their own arguments are clean", () => {
    for (const src of ["export default async function P() { return null; }", "export default function L({ children }: { children: unknown }) { return children; }", "async function P() { return null; }\nexport default P;", "const P = ({ children }: any) => children;\nexport default P;", "async function P() { return null; }\nexport { P as default };"]) expect(scanGroupSource("app/group/page.tsx", src), src).toEqual([]);
    const ok = 'import { readApprovals, readBriefings, groupFirstName, settled } from "@/lib/group-home";\nexport default async function P() { const g = await load(); readBriefings(g, new Date()); readApprovals(g); await groupFirstName(g); return settled([]); }';
    expect(scanGroupSource("app/group/page.tsx", ok)).toEqual([]);
    // the fan-out file itself may name realDeps and perLane
    expect(scanGroupSource("lib/group-home.ts", "export const realDeps = {};\nexport const perLane = () => [];\nexport const x = realDeps;")).toEqual([]);
  });

  it("the reach rule reads the extensions the scan reads (.jsx .cjs .mts .cts)", () => {
    const files: Record<string, string> = { "lib/a.cjs": '"use server";\nexport const a = 1;', "lib/b.mts": '"use server";\nexport const b = 1;', "lib/c.cts": '"use server";\nexport const c = 1;', "components/d.jsx": '"use server";\nexport const d = 1;' };
    const read = (p: string) => files[p] ?? null;
    for (const [spec, hit] of [["@/lib/a.cjs", "lib/a.cjs"], ["@/lib/b.mts", "lib/b.mts"], ["@/lib/c.cts", "lib/c.cts"], ["@/components/d.jsx", "components/d.jsx"], ["@/lib/a", "lib/a.cjs"], ["@/components/d", "components/d.jsx"]] as const) expect(reachableForbidden("lib/group-x.ts", `import { x } from "${spec}";`, read), spec).toEqual([`lib/group-x.ts > ${hit}`]);
    for (const p of ["lib/group-a.jsx", "lib/group-a.cjs", "lib/group-a.mts", "lib/group-a.cts", "components/group/x.jsx"]) expect(isGroupPath(p), p).toBe(true);
    for (const p of ["lib/group-a.test.jsx", "lib/group-a.spec.mts"]) expect(isGroupPath(p), p).toBe(false);
  });

  it("the reach rule follows imports through ANY number of levels, non-group files included, and reports the chain", () => {
    const files: Record<string, string> = {
      "lib/other-actions.ts": '"use server";\nexport async function a() {}',
      "lib/sneaky.ts": "// a note\n/* more */\n\n  'use server';\nexport async function b() {}",
      "lib/fine.ts": '// "use server" in a comment only\nexport const c = 1;',
      "app/group/local.ts": '"use server";\nexport const d = 1;',
      "components/dir/index.tsx": '"use server";\nexport const e = 1;',
      // a three-level chain: group page > components/card > components/inner > components/reply-drawer (a write module)
      "components/card.tsx": 'import { Inner } from "./inner";\nexport const Card = Inner;',
      "components/inner.tsx": 'import { Drawer } from "@/components/reply-drawer";\nexport const Inner = Drawer;',
      "components/reply-drawer.tsx": '"use client";\nexport const Drawer = 1;',
      // the same chain through a use-server file at the bottom
      "lib/l1.ts": 'export { x } from "./l2";',
      "lib/l2.ts": 'const m = await import("./l3");\nexport const x = m;',
      "lib/l3.ts": '"use server";\nexport const y = 1;',
      // a cycle and a type-only edge do not hang or count
      "lib/c1.ts": 'import { c2 } from "./c2";\nexport const c1 = c2;',
      "lib/c2.ts": 'import { c1 } from "./c1";\nimport type { T } from "./other-actions";\nexport const c2 = c1;',
      "app/sign-in/actions.ts": '"use server";\nexport async function signOut() {}',
    };
    const read = (p: string) => files[p] ?? null;
    const run = (rel: string, src: string) => reachableForbidden(rel, src, read);
    expect(run("app/group/page.tsx", 'import { a } from "@/lib/other-actions";')).toEqual(["app/group/page.tsx > lib/other-actions.ts"]);
    expect(run("app/group/page.tsx", 'import { b } from "../../lib/sneaky";')).toEqual(["app/group/page.tsx > lib/sneaky.ts"]);
    expect(run("app/group/page.tsx", 'import { d } from "./local";')).toEqual(["app/group/page.tsx > app/group/local.ts"]);
    expect(run("lib/group-x.ts", 'import { e } from "@/components/dir";')).toEqual(["lib/group-x.ts > components/dir/index.tsx"]);
    expect(run("app/group/page.tsx", 'import { Card } from "@/components/card";')).toEqual(["app/group/page.tsx > components/card.tsx > components/inner.tsx > components/reply-drawer.tsx"]);
    expect(run("components/group-x.tsx", 'import { x } from "@/lib/l1";')).toEqual(["components/group-x.tsx > lib/l1.ts > lib/l2.ts > lib/l3.ts"]);
    expect(run("components/group-x.tsx", 'import { c1 } from "@/lib/c1";')).toEqual([]); // cycle, and a type-only edge to a server action
    expect(run("app/group/page.tsx", 'import { c } from "@/lib/fine";\nimport { x } from "react";\nimport { y } from "@nichols/ui";\nimport { z } from "@/lib/missing";')).toEqual([]);
    expect(run("app/group/layout.tsx", 'import { signOut } from "../sign-in/actions";')).toEqual([]); // the one pinned server action
    expect(resolveSpecifier("app/group/more/page.tsx", "../../../lib/x")).toBe("lib/x");
    expect(resolveSpecifier("lib/group-x.ts", "react")).toBeNull();
    for (const bad of ["components/reply-action.tsx", "components/news-refresh.tsx", "components/briefing-auto.tsx", "app/[laneId]/briefing-actions.ts", "app/[laneId]/news-actions.ts", "components/messages-send.tsx", "lib/reply.ts", "lib/x-actions.ts", "components/mail-compose.tsx", "lib/mail-compose-drafts.ts"]) expect(WRITE_MODULE_DENY.test(bad), bad).toBe(true); // T-350: the Mail pane composer is a write module too
    for (const fine of ["components/attention-rows.tsx", "components/home-ai-briefing.tsx", "lib/reply-text.ts", "lib/news-time.ts"]) expect(WRITE_MODULE_DENY.test(fine), fine).toBe(false);
  });

  it("T-316: a reply module is reached only along the three pinned edges with the pinned names; every other edge, name, namespace, default or re-export, and every other write module, is reported (a bad sample for each change)", () => {
    const files: Record<string, string> = {
      "components/group-home-attention.tsx": 'import { ReplyAction } from "./reply-action";\nexport const A = ReplyAction;',
      "components/reply-action.tsx": '"use client";\nimport { ReplyDrawer } from "./reply-drawer";\nexport const ReplyAction = ReplyDrawer;',
      "components/reply-drawer.tsx": '"use client";\nimport { callApprovals } from "@/lib/reply-client";\nexport const ReplyDrawer = callApprovals;',
      "lib/reply-client.ts": "export const callApprovals = 1;\nexport const other = 2;",
      "components/group-calendar-page.tsx": 'import { LaneNotice } from "./group-lane-notice";',
      "components/group-lane-notice.tsx": "export const LaneNotice = 1;",
      "components/news-refresh.tsx": '"use client";\nexport const N = 1;',
      "components/messages-send.tsx": '"use client";\nexport const M = 1;',
      "lib/x-actions.ts": '"use server";\nexport const x = 1;',
      "lib/reply.ts": "export const r = 1;",
    };
    const run = (rel: string, src: string) => reachableForbidden(rel, src, (q) => (q === rel ? src : (files[q] ?? null)));
    const real = (rel: string) => run(rel, files[rel] as string);
    // the real shape: the attention list > ReplyAction > ReplyDrawer > the client helper: allowed
    expect(real("components/group-home-attention.tsx")).toEqual([]);
    // the pages that only draw a company line reach nothing
    expect(real("components/group-calendar-page.tsx")).toEqual([]);
    // BAD: any other group file importing the Reply control, the drawer or the helper (Calendar, Inbox, Finance, Messages, Contacts pages)
    for (const [name, spec, mod] of [["ReplyAction", "@/components/reply-action", "components/reply-action.tsx"], ["ReplyDrawer", "@/components/reply-drawer", "components/reply-drawer.tsx"], ["callApprovals", "@/lib/reply-client", "lib/reply-client.ts"]] as const) {
      for (const rel of ["components/group-calendar-page.tsx", "components/group-inbox-page.tsx", "components/group-finance-page.tsx", "components/group-messages-page.tsx", "app/group/contacts/page.tsx"]) {
        expect(run(rel, `import { ${name} } from "${spec}";`), `${rel} > ${name}`).toEqual([`${rel} > ${mod}`]);
      }
    }
    // BAD: the allowed importer taking another name, a namespace, a default, or re-exporting
    expect(run("components/group-home-attention.tsx", 'import { ReplyAction, ReplyTrigger } from "./reply-action";')).toEqual(["components/group-home-attention.tsx > components/reply-action.tsx"]);
    expect(run("components/group-home-attention.tsx", 'import * as R from "./reply-action";')).toEqual(["components/group-home-attention.tsx > components/reply-action.tsx"]);
    expect(run("components/group-home-attention.tsx", 'import R from "./reply-action";')).toEqual(["components/group-home-attention.tsx > components/reply-action.tsx"]);
    expect(run("components/group-home-attention.tsx", 'export { ReplyAction } from "./reply-action";')).toEqual(["components/group-home-attention.tsx > components/reply-action.tsx"]);
    // BAD: the attention list importing the drawer or the helper directly, or the Reply control importing the helper
    expect(run("components/group-home-attention.tsx", 'import { ReplyDrawer } from "./reply-drawer";')).toEqual(["components/group-home-attention.tsx > components/reply-drawer.tsx"]);
    expect(run("components/group-home-attention.tsx", 'import { callApprovals } from "@/lib/reply-client";')).toEqual(["components/group-home-attention.tsx > lib/reply-client.ts"]);
    // BAD: a second importer of an already-walked reply module is still reported (the walk does not hide it)
    expect(run("components/group-home-attention.tsx", 'import { ReplyAction } from "./reply-action";\nimport { ReplyDrawer } from "./reply-drawer";')).toEqual(["components/group-home-attention.tsx > components/reply-drawer.tsx"]);
    // BAD: another group page reaching the Reply control THROUGH the attention list (importing the list itself, or a name it re-binds): the edges are the allowed ones, the start is not
    for (const rel of ["components/group-calendar-page.tsx", "components/group-inbox-page.tsx", "components/group-finance-page.tsx", "components/group-messages-page.tsx", "app/group/contacts/page.tsx", "components/group-new.tsx"]) {
      expect(run(rel, 'import { A } from "@/components/group-home-attention";'), rel).toEqual([`${rel} > components/group-home-attention.tsx > components/reply-action.tsx`]);
    }
    // the group Home page is the one page that may (it draws the attention list)
    expect(run("app/group/page.tsx", 'import { A } from "@/components/group-home-attention";')).toEqual([]);
    // BAD: every other write module stays denied, from the attention list too
    for (const [spec, mod] of [["./news-refresh", "components/news-refresh.tsx"], ["./messages-send", "components/messages-send.tsx"], ["@/lib/x-actions", "lib/x-actions.ts"], ["@/lib/reply", "lib/reply.ts"]] as const) {
      expect(run("components/group-home-attention.tsx", `import { z } from "${spec}";`), spec).toEqual([`components/group-home-attention.tsx > ${mod}`]);
    }
  });

  it("T-316: a group file other than the attention list imports no reply module (the import allow-list), and the fan-out file's new imports are the pinned ones only", () => {
    const bad = (rel: string, src: string) => importViolations(rel, src);
    expect(bad("components/group-calendar-page.tsx", 'import { ReplyAction } from "@/components/reply-action";')).toEqual(["import not on the allow-list: @/components/reply-action"]);
    expect(bad("components/group-home-attention.tsx", 'import { ReplyAction } from "@/components/reply-action";')).toEqual([]);
    expect(bad("components/group-home-attention.tsx", 'import { ReplyDrawer } from "@/components/reply-drawer";')).toHaveLength(1);
    expect(bad("components/group-home-attention.tsx", 'import { ReplyTrigger } from "@/components/reply-action";')).toHaveLength(1);
    // T-350: the Mail pane's composer is reached by no group file (not even along the pinned reply edges)
    for (const from of ["components/group-home-attention.tsx", "components/group-inbox-page.tsx", "lib/group-home.ts", "components/group-calendar-page.tsx"]) {
      expect(bad(from, 'import { MailCompose } from "@/components/mail-compose";'), from).toHaveLength(1);
      expect(bad(from, 'import { mailComposeDrafts } from "@/lib/mail-compose-drafts";'), from).toHaveLength(1);
    }
    expect(bad("lib/group-home.ts", 'import { microsoftReplyableFor } from "./reply-microsoft-live";')).toEqual([]);
    expect(bad("lib/group-home.ts", 'import { approvalsDeps } from "@nichols/approvals/wire";')).toHaveLength(1); // the approvals module's own dependencies (service-role rpc, the email write preparer) stay out of every group file
    expect(bad("lib/group-home.ts", 'import { replyableMicrosoftConnections } from "./reply-microsoft-rows";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { approveAndExecuteEmail } from "@nichols/approvals/wire";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { handleApprovals } from "@/lib/approvals";')).toHaveLength(1);
    expect(bad("lib/group-merge.ts", 'import { approvalsDeps } from "@nichols/approvals/wire";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { emailWriteAllowed, hiddenModuleResponse } from "@/lib/lane-modules";')).toHaveLength(1);
  });

  it("the reach rule reports a reached file that imports an AI or connector module (and ignores a type-only import of one)", () => {
    const files: Record<string, string> = {
      "lib/ai-user.ts": 'import { run } from "@nichols/ai";\nexport const a = run;',
      "lib/conn-user.ts": `import { list } from "${GOOGLE_ENTRY}";\nexport const b = list;`,
      "lib/sdk-user.ts": 'import Anthropic from "@anthropic-ai/sdk";\nexport const c = Anthropic;',
      "lib/oai-user.ts": 'import OpenAI from "openai";\nexport const d = OpenAI;',
      "lib/mid.ts": 'import { a } from "./ai-user";\nexport const m = a;',
      "lib/types-only.ts": 'import type { T } from "@nichols/ai";\nexport type U = T;',
    };
    const read = (p: string) => files[p] ?? null;
    const run = (src: string) => reachableForbidden("components/group-x.tsx", src, read);
    expect(run('import { a } from "@/lib/ai-user";')).toEqual(["components/group-x.tsx > lib/ai-user.ts > @nichols/ai"]);
    expect(run('import { b } from "@/lib/conn-user";')).toEqual([`components/group-x.tsx > lib/conn-user.ts > ${GOOGLE_ENTRY}`]);
    expect(run('import { c } from "@/lib/sdk-user";')).toEqual(["components/group-x.tsx > lib/sdk-user.ts > @anthropic-ai/sdk"]);
    expect(run('import { d } from "@/lib/oai-user";')).toEqual(["components/group-x.tsx > lib/oai-user.ts > openai"]);
    expect(run('import { m } from "@/lib/mid";')).toEqual(["components/group-x.tsx > lib/mid.ts > lib/ai-user.ts > @nichols/ai"]);
    expect(run('import { u } from "@/lib/types-only";')).toEqual([]);
  });

  it("T-315: the connector entries a reached file may import are pinned by file and specifier; the same file importing another one, or any other file importing a listed one, is reported", () => {
    const files: Record<string, string> = {
      "lib/teams-chats.ts": 'import { listChats } from "@nichols/connectors/teams-reader";\nexport const a = listChats;',
      "lib/other.ts": 'import { listChats } from "@nichols/connectors/teams-reader";\nexport const b = listChats;',
      "lib/teams-connection.ts": 'import { MAIL_CONNECT_ROLES as x } from "@nichols/connectors/oauth";\nimport { w } from "@nichols/connectors/teams-send";\nexport const c = [x, w];',
    };
    const read = (p: string) => files[p] ?? null;
    const run = (src: string) => reachableForbidden("components/group-x.tsx", src, read);
    expect(run('import { a } from "@/lib/teams-chats";')).toEqual([]);
    expect(run('import { b } from "@/lib/other";')).toEqual(["components/group-x.tsx > lib/other.ts > @nichols/connectors/teams-reader"]);
    expect(run('import { c } from "@/lib/teams-connection";')).toEqual(["components/group-x.tsx > lib/teams-connection.ts > @nichols/connectors/teams-send"]);
  });

  it("F1: an allowed file importing a name it does not import today from an allowed specifier, a namespace or a re-export, or any file reaching markRead, is reported with its own message", () => {
    const one = (path: string, src: string) => reachableForbidden("components/group-x.tsx", 'import { z } from "@/' + path.replace(/\.ts$/, "") + '";', (p) => (p === path ? src : null));
    expect(one("lib/teams-connection.ts", 'import { teamsSettingsOf, disconnectTeams } from "@nichols/connectors/teams-settings";\nexport const a = [teamsSettingsOf, disconnectTeams];')).toEqual(["components/group-x.tsx > lib/teams-connection.ts > @nichols/connectors/teams-settings (disconnectTeams)"]);
    expect(one("lib/google-connection.ts", 'import { CONNECT_ROLES, oauthFlow } from "@nichols/connectors/oauth";\nexport const a = [CONNECT_ROLES, oauthFlow];')).toEqual(["components/group-x.tsx > lib/google-connection.ts > @nichols/connectors/oauth (oauthFlow)"]);
    expect(one("lib/google-connection.ts", 'import { createConnectHandlers } from "@nichols/connectors/oauth";\nexport const a = createConnectHandlers;')).toEqual(["components/group-x.tsx > lib/google-connection.ts > @nichols/connectors/oauth (createConnectHandlers)"]);
    expect(one("lib/teams-chats.ts", 'import * as reader from "@nichols/connectors/teams-reader";\nexport const a = reader;')).toEqual(["components/group-x.tsx > lib/teams-chats.ts > @nichols/connectors/teams-reader (namespace import)"]);
    expect(one("lib/teams-chats.ts", 'export { listChats } from "@nichols/connectors/teams-reader";')).toEqual(["components/group-x.tsx > lib/teams-chats.ts > @nichols/connectors/teams-reader (re-export)"]);
    expect(one("lib/teams-chats.ts", 'import { listChats, openChat } from "@nichols/connectors/teams-reader";\nexport const a = [listChats, openChat];')).toEqual([]); // names it imports today (and a subset) stay fine
    // markRead (a database write in a file the group reaches) imported by a name, a namespace or a re-export; reading the markers stays fine
    const reads = { "lib/teams-reads.ts": "export const readMarkersMany = 1;\nexport const markRead = 2;" };
    const reach = (src: string) => reachableForbidden("app/group/messages/page.tsx", src, (p) => reads[p as keyof typeof reads] ?? null);
    expect(reach('import { markRead } from "@/lib/teams-reads";')).toEqual(["app/group/messages/page.tsx > lib/teams-reads.ts > markRead"]);
    expect(reach('import * as r from "@/lib/teams-reads";')).toEqual(["app/group/messages/page.tsx > lib/teams-reads.ts > markRead"]);
    expect(reach('export { markRead } from "@/lib/teams-reads";')).toEqual(["app/group/messages/page.tsx > lib/teams-reads.ts > markRead"]);
    expect(reach('import { readMarkersMany } from "@/lib/teams-reads";')).toEqual([]);
    // the write is reported on every import of that file, not only the first one that reaches it: a second statement in the same file, and a later file
    expect(reach('import { readMarkersMany } from "@/lib/teams-reads";\nimport { markRead } from "@/lib/teams-reads";')).toEqual(["app/group/messages/page.tsx > lib/teams-reads.ts > markRead"]);
    const two = { ...reads, "lib/chats-a.ts": 'import { readMarkersMany } from "./teams-reads";\nexport const a = readMarkersMany;', "lib/chats-b.ts": 'import { markRead } from "./teams-reads";\nexport const b = markRead;' };
    const later = reachableForbidden("app/group/messages/page.tsx", 'import { a } from "@/lib/chats-a";\nimport { b } from "@/lib/chats-b";', (q) => two[q as keyof typeof two] ?? null);
    expect(later).toEqual(["app/group/messages/page.tsx > lib/chats-b.ts > lib/teams-reads.ts > markRead"]);
  });

  it("the allow-list of imports: a new value import in each kind of file fails until it is added to IMPORT_ALLOW; types are free; other group files are free", () => {
    const bad = (rel: string, src: string) => importViolations(rel, src);
    expect(bad("components/group-x.tsx", 'import { inboxFor } from "@/lib/inbox";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import { anything } from "@/lib/lane-reads";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import { AttentionSection } from "@/components/home-briefing";')).toHaveLength(1); // not an allowed name from an allowed-looking neighbour
    expect(bad("components/group-x.tsx", 'import { AttentionRow, ReplyAction } from "@/components/attention-rows";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import Home from "@/components/home-page";')).toHaveLength(1);
    expect(bad("lib/group-merge.ts", 'import { rankAttention } from "@nichols/briefing/domain";')).toHaveLength(1);
    expect(bad("lib/group-merge.ts", 'import { guards } from "./guards";')).toHaveLength(1);
    expect(bad("lib/group-sections.ts", 'import { guards } from "./guards";')).toHaveLength(1);
    // T-313: the fan-out file takes the company Inbox's list loaders and its parser, and never the message reader (no body is read on a group page)
    expect(bad("lib/group-home.ts", 'import { inboxFor, waitingFor, isWaitingView, parseInboxQuery, PAGE_SIZE } from "./inbox";')).toEqual([]);
    expect(bad("lib/group-home.ts", 'import { mailboxesFor, mailboxIdOf } from "./inbox";')).toEqual([]);
    // T-327 / T-328: a component takes neither (the mailbox list reaches it inside the reader's results, the shape check is the reader's)
    expect(bad("components/group-x.tsx", 'import { mailboxesFor } from "@/lib/inbox";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import { mailboxIdOf } from "@/lib/inbox";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { messageFor } from "./inbox";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { openMessage } from "./inbox";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { financeOverviewFor, financePnlFor, parsePeriod } from "./finance-page";\nimport { homeFinanceDetailFor } from "./home-finance-detail";')).toEqual([]);
    expect(bad("lib/group-home.ts", 'import { loadFinancePnl } from "./finance-page";')).toHaveLength(1);
    // T-314: the group Finance page does not import the sum module or the Home money table (T-345: both files are gone; the source check stays, now trivially true)
    expect(readFileSync(join(WEB, "components/group-finance-page.tsx"), "utf8")).not.toMatch(/group-money-sum|sumShown|group-home-money/); // the file itself is checked
    expect(bad("lib/group-home.ts", 'import { briefingFor, loadBriefing } from "./briefing";')).toHaveLength(1);
    // T-322: the fan-out file takes the two combined reads and nothing else of that module; the run is never importable from a group file
    expect(bad("lib/group-home.ts", 'import { combinedEligible, latestCombined } from "./combined-summary";')).toEqual([]);
    expect(bad("lib/group-home.ts", 'import { parseCombinedCopy } from "./combined-summary";')).toHaveLength(1);
    expect(bad("lib/group-home.ts", 'import { runCombinedSummary } from "./combined-summary-run";')).toHaveLength(1);
    expect(bad("components/group-x.tsx", 'import { latestCombined } from "@/lib/combined-summary";')).toHaveLength(1);
    expect(bad("lib/group-merge.ts", 'import { combinedEligible } from "./combined-summary";')).toHaveLength(1);
    expect(bad("lib/group-merge.ts", 'import type { CombinedCopy } from "./combined-summary";')).toEqual([]); // types are free
    expect(bad("app/group/page.tsx", 'import { GroupAttention } from "@/components/group-home-attention";\nimport { x } from "@/components/home-page";')).toHaveLength(1);
    // free: types, other group files, the named neighbours
    expect(bad("components/group-x.tsx", 'import type { BriefingView } from "@/lib/briefing";\nimport { type MailSection } from "@/lib/briefing";\nimport { settled } from "@/lib/group-home";\nimport { Y } from "./group-y";')).toEqual([]);
    expect(bad("components/group-x.tsx", 'import Link from "next/link";\nimport { useRef } from "react";\nimport { Badge } from "@nichols/ui";\nimport { AttentionRow } from "./attention-rows";')).toEqual([]);
    expect(bad("lib/group-home.ts", 'import { briefingFor, latestBriefing, withSummaryApplied } from "./briefing";\nimport { waitingCount } from "./approvals-count";')).toEqual([]);
  });

  it("the import allow-lists as they stand are pinned (a new import is a visible edit here)", () => {
    expect(IMPORT_ALLOW.fanout).toEqual({
      "@nichols/core/auth": ["AuthError"],
      "lib/approvals-count": ["waitingCount"],
      "lib/briefing": ["briefingFor", "latestBriefing", "withSummaryApplied"],
      "lib/first-name": ["firstNameFor"],
      "lib/guards": ["guards"],
      "lib/home-finance": ["hasFinanceView", "homeFinanceFor"],
      "lib/home-tz": ["HOME_TZ"],
      "lib/lane-modules": ["laneGate"],
      "lib/inbox": ["PAGE_SIZE", "inboxFor", "isWaitingView", "mailboxIdOf", "mailboxesFor", "parseInboxQuery", "waitingFor"],
      "lib/home-finance-detail": ["homeFinanceDetailFor"],
      "lib/finance-page": ["financeOverviewFor", "financePnlFor", "parsePeriod"],
      "lib/calendar-page": ["calendarFor"],
      "lib/calendar-time": ["parseCalendarQuery", "periodFor", "ymdOf"],
      "lib/teams-chats": ["loadChatLists"],
      "lib/teams-connection": ["teamsSectionFor"],
      "lib/teams-messages": ["messagesStateOf"],
      "lib/combined-summary": ["combinedEligible", "latestCombined"],
      "lib/signal-texts-real": ["signalGroupFor"],
    });
    expect(IMPORT_ALLOW.merge).toEqual({ "@nichols/briefing/domain": ["attentionBand", "formatDateTimeIn", "sameInvitation", "staleDataLine"], "lib/home-text": ["fieldText", "sentencesText"], "lib/news-time": ["newsTime"] });
    expect(IMPORT_ALLOW.sections).toEqual({});
    expect(IMPORT_ALLOW.component).toEqual({
      react: "*",
      "next/link": "*",
      "@nichols/ui": "*",
      "@nichols/briefing/domain": ["aheadSummaryText", "formatDayIn"],
      "lib/home-tz": ["HOME_TZ"],
      "lib/fresh-window": ["freshWindowText"],
      "lib/home-finance": ["connectionNote"],
      "components/attention-rows": ["AttentionRow", "LookAheadRow", "TodayEventRow"],
      "components/home-ai-briefing": ["notesByMessage"],
      "components/calendar-page": ["MonthView", "TimeView", "Toolbar", "paint"],
      "components/calendar-nav": ["CalendarFrame"],
      "lib/chat-memory": ["initialsOf"],
      "components/page-skeleton": ["CardSkeleton"],
      "lib/messages-href": ["hrefFor"],
      "components/inbox-row": ["InboxListRow", "inboxWhen"],
      "components/joined-control": ["JoinedControl"],
      "components/finance-page": ["KPI_CARDS", "PeriodLinksAt"],
      "lib/finance-reports": ["FINANCE_TABS"],
    });
    // The kind list of the access files no longer holds the guards; one file (the access check) is granted them on its own.
    expect(IMPORT_ALLOW.access).toEqual({
      react: ["cache"],
      "next/navigation": ["redirect"],
      "next/server": ["connection"],
      "@nichols/core/auth": ["AuthError"],
      "@nichols/core/env/server": ["getGroupViewSetting"],
    });
    expect(IMPORT_ALLOW_FILE["lib/group-page.ts"]).toEqual({ "lib/guards": ["guards"] }); // the whole table is pinned in the T-316 test below
    expect(IMPORT_ALLOW.page).toEqual({
      react: "*",
      "next/link": "*",
      "@nichols/ui": "*",
      "next/navigation": ["notFound"],
      "lib/brand": ["BRAND"],
      "lib/format-date": ["eyebrowDate"],
      "lib/home-tz": ["HOME_TZ"],
      "components/page-skeleton": ["CardSkeleton", "PageSkeleton"],
      "components/home-auto-refresh": ["HomeAutoRefresh"],
      "components/shell": ["Shell"],
      "components/shell-fallback": ["ShellFallback"],
      "components/sign-out-form": ["SignOutForm"],
      "components/theme-toggle": ["ThemeToggle"],
      "app/sign-in/actions": ["signOut"],
    });
    expect(GROUP_HOME_PUBLIC).toEqual({ readBriefings: 2, readApprovals: 1, groupFirstName: 1, settled: 1, readCalendars: 2, readMessages: 1, readGroupModules: 1, readInbox: 2, readFinancePage: 2, offeredGroupPages: 2, readCombined: 1, readGroupTasks: 1, readSignal: 1 });
    expect(FANOUT_ONLY_IDENTIFIERS).toEqual(["realDeps", "perLane", "groupFirstNameWith", "readBriefingsWith", "readApprovalsWith", "readCalendarsWith", "readMessagesWith", "readGroupModulesWith", "readInboxWith", "readFinancePageWith", "readCombinedWith", "readGroupTasksWith", "readSignalWith"]);
    expect(Object.keys(IMPORT_ALLOW.page).sort()).toEqual(["@nichols/ui", "app/sign-in/actions", "components/home-auto-refresh", "components/page-skeleton", "components/shell", "components/shell-fallback", "components/sign-out-form", "components/theme-toggle", "lib/brand", "lib/format-date", "lib/home-tz", "next/link", "next/navigation", "react"]);
    // only the fan-out kind imports a loader; no other kind lists one
    const LOADERS = ["briefingFor", "latestBriefing", "loadBriefing", "waitingCount", "homeFinanceFor", "homeFinanceDetailFor", "hasFinanceView", "laneGate", "firstNameFor", "homeFor", "inboxFor", "calendarFor", "guards"];
    for (const kind of ["merge", "sections", "component", "page"] as const) for (const names of Object.values(IMPORT_ALLOW[kind])) if (names !== "*") for (const n of names) expect(LOADERS, `${kind}: ${n}`).not.toContain(n);
    // T-323: the sign-out, and the ONE action file under app/group (pinned by exact path; its own tests are in the describe "the only server action under app/group").
    expect(SERVER_ACTION_REACH_ALLOW).toEqual(["app/sign-in/actions.ts", "app/group/combined-summary-actions.ts"]);
    expect(IMPORT_ALLOW.action).toEqual({
      "@nichols/core/auth": ["AuthError"],
      "lib/guards": ["guards"],
      "lib/group-lanes": ["groupLanes"],
      "lib/group-setting": ["readGroupSetting"],
      "lib/combined-summary-run": ["combinedSummaryPoll", "startCombinedSummary"],
      "next/server": ["after"],
    });
    expect(IMPORT_ALLOW.client).toEqual({ react: "*", "next/navigation": ["useRouter"] });
  });

  it("T-316: the one-file import grants and the reply edges are pinned (a new import, a new edge or another name is a visible edit here)", () => {
    expect(IMPORT_ALLOW_FILE).toEqual({
      "lib/group-page.ts": { "lib/guards": ["guards"] },
      "lib/group-home.ts": { "lib/lane-modules": ["emailWriteAllowed"], "lib/reply-microsoft-live": ["microsoftReplyableFor"] },
      "components/group-home-attention.tsx": { "components/reply-action": ["ReplyAction"] },
      "components/group-home-combined-summary.tsx": { "components/combined-summary-auto": ["CombinedSummaryAuto"], "components/combined-summary-menu": ["CombinedSummaryMenu"] },
      "components/group-messages-page.tsx": { "components/chat-side-pane": ["MessagesPane", "MessagesPaneEmpty", "MessagesPaneFrame"] },
      "components/group-inbox-page.tsx": { "components/selectable-row-link": ["SelectableRowLink"] },
      "components/group-tasks-page.tsx": { "components/tasks/tasks-app": ["TasksApp"] },
      "components/group-messages-all.tsx": { "components/selectable-row-link": ["SelectableRowLink"], "@nichols/briefing/domain": ["senderLabel"] },
      "components/group-messages-pane.tsx": { "components/chat-side-pane": ["MessagesPaneAlone"], "components/signal/signal-group-pane": ["SignalGroupPane"] },
      "app/group/messages/layout.tsx": { "components/messages-query-frame": ["MessagesQueryFrame"], "components/inbox-scope": ["InboxScope"] },
      [READER_PAGE_MSG]: { "components/module-gate": ["ModuleGate"], "components/mail-read": ["MailRead"], "components/inbox-settled": ["MailSettled"], "components/compose-slot": ["ComposeSlot", "composeModeOf"] },
      "app/group/inbox/layout.tsx": { "components/inbox-frame": ["InboxFrame"], "components/inbox-scope": ["InboxScope"] },
      [READER_PAGE]: { "components/module-gate": ["ModuleGate"], "components/mail-read": ["MailRead"], "components/inbox-settled": ["MailSettled"], "components/compose-slot": ["ComposeSlot", "composeModeOf"] },
    });
    expect(REPLY_REACH_ROOTS).toEqual(["app/group/page.tsx", "components/group-home-attention.tsx"]);
    expect(REPLY_REACH_ALLOW).toEqual({
      "components/group-home-attention.tsx": { "components/reply-action.tsx": ["ReplyAction"] },
      "components/reply-action.tsx": { "components/reply-drawer.tsx": ["ReplyDrawer"] },
      "components/reply-drawer.tsx": { "lib/reply-client.ts": ["callApprovals", "errorText", "invalidAddresses", "splitAddresses", "stepUpHref"] },
    });
    // The deny-list itself is unchanged: every write module stays denied except along those three edges.
    for (const bad of ["components/news-refresh.tsx", "components/briefing-auto.tsx", "app/[laneId]/briefing-actions.ts", "app/[laneId]/news-actions.ts", "components/messages-send.tsx", "lib/teams-send-x.ts", "lib/reply.ts", "lib/x-actions.ts", "components/mail-compose.tsx"]) expect(WRITE_MODULE_DENY.test(bad), bad).toBe(true);
  });

  it("the allow-lists are pinned: request tokens and fetch are empty, the one company opener is the fan-out file", () => {
    // T-312, T-313, T-314: exactly three files read the address, and they are the only pages that take a prop besides children: Calendar (`view`, `date`), Inbox (`filter`, `view` and the member companies'
    // cursor keys `c.<CODE>`: the one place a lane code takes part in an address key, built from the access check's members) and Finance (`period`).
    expect(REQUEST_TOKEN_ALLOW).toEqual({ "app/group/calendar/page.tsx": ["searchParams"], "app/group/inbox/page.tsx": ["searchParams"], "app/group/finance/page.tsx": ["searchParams"], "app/group/messages/page.tsx": ["searchParams"], [READER_PAGE]: ["params", "searchParams"], "app/group/inbox/default.tsx": ["searchParams"] , [READER_PAGE_MSG]: ["params", "searchParams"], "app/group/messages/default.tsx": ["searchParams"], "app/group/messages/@reader/page.tsx": ["searchParams"] });
    expect(PAGE_PROP_ALLOW).toEqual({ "app/group/calendar/page.tsx": ["searchParams"], "app/group/inbox/page.tsx": ["searchParams"], "app/group/finance/page.tsx": ["searchParams"], "app/group/messages/page.tsx": ["searchParams"], [READER_PAGE]: ["params", "searchParams"], "app/group/inbox/default.tsx": ["searchParams"], "app/group/inbox/layout.tsx": ["reader"] , [READER_PAGE_MSG]: ["params", "searchParams"], "app/group/messages/default.tsx": ["searchParams"], "app/group/messages/@reader/page.tsx": ["searchParams"], "app/group/messages/layout.tsx": ["reader"] });
    // T-373: `params` is read by exactly ONE group file.
    expect(Object.entries(REQUEST_TOKEN_ALLOW).filter(([, t]) => t.includes("params")).map(([f]) => f)).toEqual(READER_PAGES); // T-401: the open mail's reader exists once under Mail and once under Messages
    expect(MAIL_READ_REACH_ALLOW).toEqual({ [READER_PAGE]: ["MailRead"], [READER_PAGE_MSG]: ["MailRead"] });
    expect(PANE_ROOTS).toEqual(["app/group/messages/page.tsx", "components/group-messages-page.tsx", "app/group/messages/@reader/page.tsx", "components/group-messages-pane.tsx"]);
    expect(PANE_REACH_ALLOW).toEqual({
      "components/group-messages-page.tsx": { "components/chat-side-pane.tsx": ["MessagesPane", "MessagesPaneEmpty", "MessagesPaneFrame"] },
      "components/group-messages-pane.tsx": { "components/chat-side-pane.tsx": ["MessagesPaneAlone"] },
      "components/chat-side-pane.tsx": { "components/messages-chats.tsx": ["ChatsWorkspace", "ConversationSkeleton", "NoChatSelected", "PhoneBack"] },
      "components/messages-chats.tsx": { "components/messages-send.tsx": ["Composer", "SendScope"], "lib/teams-send-view.ts": ["loadSendView"], "components/messages-client.tsx": ["CallButtons", "ConversationMessages", "FocusConversation", "MarkRead", "MessagesRefresh"] },
      "components/messages-client.tsx": { "components/messages-send.tsx": ["PendingBubbles"] },
      "components/messages-send.tsx": {
        "lib/teams-send-marker.ts": ["clearTeamsRecords", "MAX_MARKERS", "putMarker", "readMarkers", "removeMarker", "subscribeMarkers", "unresolvedOf"],
        "lib/teams-send-text.ts": ["newRequestId", "normalizeSendText", "SEND_MAX_CHARS", "sendCharCount", "sendTextHash", "sendTextProblem"],
      },
    });
    expect(COMPOSE_REACH_ALLOW).toEqual({
      [READER_PAGE]: { "components/compose-slot.tsx": ["ComposeSlot", "composeModeOf"] },
      [READER_PAGE_MSG]: { "components/compose-slot.tsx": ["ComposeSlot", "composeModeOf"] },
      "components/compose-slot.tsx": { "components/mail-compose.tsx": ["MailCompose"] },
      "components/mail-compose.tsx": { "lib/reply-client.ts": ["callApprovals", "errorText", "invalidAddresses", "mailStepUpHref", "splitAddresses"], "lib/mail-compose-drafts.ts": ["draftItem", "mailComposeDrafts"] },
    });
    // T-315: the connector entry points that files REACHED from the group may import (the company Messages loaders), by file and specifier.
    expect(CONNECTOR_REACH_ALLOW).toEqual({
      "lib/teams-chats.ts": {
        "@nichols/connectors/teams-reader": ["listChats", "listMessages", "openChat"],
        "@nichols/connectors/teams-pure": ["callBlockReason", "chatIsUnread", "openChatUrl"],
      },
      "lib/teams-connection.ts": { "@nichols/connectors/oauth": ["MAIL_CONNECT_ROLES"], "@nichols/connectors/teams-settings": ["teamsSettingsOf"] },
      "lib/google-connection.ts": { "@nichols/connectors/oauth": ["CONNECT_ROLES", "MAIL_CONNECT_ROLES"], "@nichols/connectors/mail-policy": ["mailAccountAllowed"] },
      "lib/inbox.ts": { "@nichols/connectors/comms": ["gmailThreadUrl"] },
      "components/mail-read.tsx": { "@nichols/connectors/facade": ["readBody"] },
      "lib/teams-send-text.ts": { "@nichols/connectors/teams-pure": ["TEAMS_TEXT_MAX_CHARS", "normalizeTeamsText", "teamsCodePoints", "teamsTextProblemCode"] },
    });
    expect(WRITE_NAME_DENY).toEqual({ "lib/teams-reads.ts": ["markRead"] });
    expect(FETCH_ALLOW).toEqual([]);
    expect(COMPANY_OPENER_ALLOW).toEqual(["lib/group-home.ts"]);
  });

  it("comments are ignored exactly: a comment may name any banned word; a string, regex literal or JSX text holding comment markers hides nothing", () => {
    const words = '// params, requireLane, .from( and fetch( are only words here\n/* client.rpc("x"); "use server" */\nexport const f = 1;';
    expect(scanGroupSource("lib/group-ok.ts", words)).toEqual([]);
    expect(scanGroupSource("lib/group-x.ts", 'const a = "/*"; export const f = (x: any) => x.from("t"); // gone\n/* gone */').length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- the real files

describe("group files issue no query themselves and read nothing from the request", () => {
  it("the walk found the group files (a rename cannot silently empty it)", () => {
    for (const n of ["lib/group-lanes.ts", "lib/group-page.ts", "lib/group-setting.ts", "app/group/layout.tsx", "app/group/page.tsx", "app/group/more/page.tsx", "app/group/contacts/page.tsx", "app/group/[...rest]/page.tsx"]) expect(groupFiles, n).toContain(n);
  });

  it.each(groupFiles.map((r) => [r] as const))("%s breaks no rule", (rel) => {
    expect([...pathViolations(rel), ...scanGroupSource(rel, readFileSync(join(WEB, rel), "utf8"))]).toEqual([]);
  });

  it("no route handler or other non-page code file hides under app/group (every file there is scanned above)", () => {
    expect(walk(join(WEB, "app/group")).filter((f) => /(^|\/)route\.[a-z]+$/.test(f))).toEqual([]);
  });
});

describe("company openers", () => {
  it("only the fan-out file opens a company, and it has the fake-loader test (the allow-list is pinned)", () => {
    expect(COMPANY_OPENER_ALLOW).toEqual(["lib/group-home.ts"]);
    for (const rel of groupFiles) if (!COMPANY_OPENER_ALLOW.includes(rel)) expect(scanGroupSource(rel, readFileSync(join(WEB, rel), "utf8")), rel).not.toContain("opens a company (requireLane/requireRole/getLaneClient)");
    expect(existsSync(join(WEB, "lib/group-home.test.ts"))).toBe(true);
  }, 30_000);
  it("lib/group-home*.ts exists only together with its fake-loader test, which exercises perLane and the lane-code cases", () => {
    const homeFiles = rels("lib").filter((r) => /^lib\/group-home[^/]*\.ts$/.test(r) && !isTest(r));
    expect(homeFiles, "the fan-out file is part of this check").toContain("lib/group-home.ts");
    const proof = join(WEB, "lib/group-home.test.ts");
    expect(existsSync(proof), "lib/group-home.test.ts must exist whenever lib/group-home*.ts does").toBe(true);
    const text = readFileSync(proof, "utf8");
    for (const needle of ["perLane(", "toHaveBeenCalledTimes", "\"group\"", "undefined", "never a lane outside the members"]) expect(text, needle).toContain(needle);
  });
  const readApp = (p: string) => {
    const f = join(WEB, p);
    return existsSync(f) && statSync(f).isFile() ? readFileSync(f, "utf8") : null;
  };
  it("the whole import graph of every group file (non-group files included) reaches no server action but the pinned sign-out, and none of the write modules", () => {
    for (const rel of groupFiles) expect(reachableForbidden(rel, readFileSync(join(WEB, rel), "utf8"), readApp), rel).toEqual([]);
  }, 30_000);
  it("every exported read* function of lib/group-home.ts has a 'called once per member' case in the fake-loader test", () => {
    const exported = [...readFileSync(join(WEB, "lib/group-home.ts"), "utf8").matchAll(/export (?:async )?function (read\w+)/g)].map((m) => m[1] as string);
    expect(exported.length).toBeGreaterThanOrEqual(3);
    const proof = readFileSync(join(WEB, "lib/group-home.test.ts"), "utf8");
    for (const name of exported) expect(proof, `${name} needs a describe('${name}: ... once per member ...') in lib/group-home.test.ts`).toMatch(new RegExp(`describe\\("${name}\\b[^"]*once per member`));
  });
});

// T-311 acceptance 2 (docs/specs/group-view.md 13.3): the four named scans, each over the REAL group files and each with a sample it must catch.
describe("the 13.3 scans (T-311 acceptance 2)", () => {
  const real = groupFiles.map((rel) => ({ rel, found: [...pathViolations(rel), ...scanGroupSource(rel, readFileSync(join(WEB, rel), "utf8"))] }));
  const caught = (rel: string, src: string) => scanGroupSource(rel, src);
  const DB_FINDING = /database|rpc\/from\/schema|from\/rpc\/schema/; // every wording the scan uses for a direct query: read or call, call/apply/bind, destructuring, bracket access
  it("no direct database call: no .rpc / .from / .schema in any real group file; every way of writing one is caught", () => {
    expect(real.filter((r) => r.found.some((m) => DB_FINDING.test(m))).map((r) => r.rel)).toEqual([]);
    for (const src of ["export const f = (c: any) => c.rpc('x');", "export const f = (c: any) => c['from']('t');", "export const f = (c: any) => { const { schema } = c; return schema; };", "export const f = (c: any) => c.schema('core');"]) expect(caught("lib/group-x.ts", src).some((m) => DB_FINDING.test(m)), src).toBe(true);
  });
  it("no lane router, AI, connector or briefing-action import: none in any real group file, and each is caught", () => {
    expect(real.filter((r) => r.found.some((m) => m.startsWith("banned import"))).map((r) => r.rel)).toEqual([]);
    for (const spec of ["@nichols/core/lane-router", "@nichols/ai", "@anthropic-ai/sdk", "openai", GOOGLE_ENTRY, "@/app/[laneId]/briefing-actions", "./briefing-auto"]) expect(caught("lib/group-x.ts", `import x from "${spec}";\nexport const f = x;`).some((m) => m.startsWith("banned import")), spec).toBe(true);
  });
  it("no 'group' in any cache key, storage key or log field: none in any real group file, and each is caught", () => {
    expect(real.filter((r) => r.found.some((m) => /key containing group|log line with the word group|string cache key/.test(m))).map((r) => r.rel)).toEqual([]);
    for (const src of ['import { cache } from "react";\nexport const f = cache("group-x");', 'export const f = () => localStorage.setItem("group-open", "1");', 'export const f = () => console.warn("[group] a", "group down");']) expect(caught("lib/group-x.ts", src).some((m) => /key containing group|log line with the word group|string cache key/.test(m)), src).toBe(true);
  });
  it("no server action under app/group but the one pinned file: no other file there starts with 'use server' or imports a server action (the reach rule), and one is caught", () => {
    for (const rel of rels("app/group")) expect(startsWithUseServer(readFileSync(join(WEB, rel), "utf8")), rel).toBe(rel === ACTION_FILE);
    expect(caught("app/group/x.ts", '"use server";\nexport async function a() {}')).toContain("use server");
    expect(real.filter((r) => r.rel.startsWith("app/group/") && r.found.length > 0)).toEqual([]);
  });
});

// T-313: the Inbox cursor keys are the ONLY place a lane code takes part in an address key in the group view. The key is built in ONE function (`cursorKeyOf`, lib/group-merge.ts) and used by exactly the reader (which
// calls it with each MEMBER's code) and the component that writes the next page's link (which calls it with the codes of the drawn members).
describe("the Inbox cursor key is built in one place (T-313)", () => {
  it("no group file but lib/group-merge.ts writes a `c.` key; the reader and the component call cursorKeyOf, and nothing iterates the address", () => {
    for (const rel of groupFiles) {
      const text = readFileSync(join(WEB, rel), "utf8");
      const writes = /[`"']c\.(?:\$\{|["'`])/.test(text);
      expect(writes, rel).toBe(rel === "lib/group-merge.ts");
    }
    const reader = readFileSync(join(WEB, "lib/group-home.ts"), "utf8");
    expect(reader).toMatch(/query\[cursorKeyOf\(laneId\)\]/);
    expect(reader).not.toMatch(/Object\.(?:keys|entries|values)\(\s*query\b|for\s*\(\s*(?:const|let)\s+\w+\s+in\s+query\b/);
    expect(reader).not.toMatch(/startsWith\(["']c\./);
  });
});

// T-327 / T-328: the address names a company (`company`) and a mailbox (`mailbox`). Neither value is ever USED: the company code is looked up among the members the access check returned and only the MEMBER's own string goes on
// (to a read, a link or a log); the mailbox id is shape-checked, handed to the chosen company's loader only, and used there only if Coverage lists it among the caller's own mailboxes of that company. This is the test of that rule.
describe("a company code or a connection id from the address is only looked up, never used (T-327, T-328)", () => {
  const reader = () => readFileSync(join(WEB, "lib/group-home.ts"), "utf8");
  /** The places an address value can enter a group file: `query[KEY]` or `query.company` / `query.mailbox`. */
  const entries = (text: string) => [...text.matchAll(/\bquery\s*(?:\[\s*([A-Z_]+)\s*\]|\.(company|mailbox)\b)/g)].map((m) => m[1] ?? m[2]);
  /** The violations in one file's text; the same rules are applied to the BAD samples below, which must fail. */
  const violations = (rel: string, text: string): string[] => {
    const out: string[] = [];
    // T-372: lib/group-messages-address.ts is the second place an address value is looked up (Teams' company and account, in what the reads returned); it is tested by its own unit test.
    if (rel !== "lib/group-home.ts" && rel !== "lib/group-messages-address.ts" && entries(text).length > 0) out.push("an address value is read outside the reader");
    if (rel === "lib/group-home.ts") {
      // the company value is compared with the members' codes and only the member's own code is kept
      if (!/group\.members\.find\(\(m\) =>[^\n]*m\.laneId === wanted\)/.test(text)) out.push("the company value is not looked up among the members");
      if (/(?:company|laneId):\s*wanted\b|\[wanted\]|\$\{wanted\}/.test(text)) out.push("the raw company value is used");
      if (!/mailboxIdOf\(query\[MAILBOX_KEY\]\)/.test(text)) out.push("the mailbox value is not shape-checked");
      if (/console\.\w+\([^\n]*\b(?:wanted|mailbox|box)\b/.test(text)) out.push("a mailbox or company value reaches a log");
      // the address object is not destructured, and the one name the company value is given is `wanted` (the name the lookup rule above follows)
      if (/\{[^}]*\b(?:company|mailbox)\b[^}]*\}\s*=\s*query\b/.test(text)) out.push("the address is destructured");
      for (const m of text.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*query\s*(?:\[\s*COMPANY_KEY\s*\]|\.company\b)/g)) if (m[1] !== "wanted") out.push("the company value is assigned to another name");
    }
    if (rel.startsWith("components/") && /\bread\.(?:mailbox|query|wanted)\b/.test(text)) out.push("a component reads the raw address");
    if (rel !== "lib/group-merge.ts" && /\.(?:set|get|has)\(\s*["'](?:company|mailbox)["']|\[\s*["'](?:company|mailbox)["']\s*\]/.test(text)) out.push("a key is written outside lib/group-merge.ts");
    return out;
  };
  it("the reader looks the company up among the members, shape-checks the mailbox and logs neither; no other group file reads or writes these keys", () => {
    expect(violations("lib/group-home.ts", reader())).toEqual([]);
    expect(reader()).toMatch(/company: company\?\.laneId \?\? null/);
    for (const rel of groupFiles) if (rel !== "lib/group-home.ts") expect(violations(rel, readFileSync(join(WEB, rel), "utf8")), rel).toEqual([]);
    expect(readFileSync(join(WEB, "lib/group-merge.ts"), "utf8")).toMatch(/export const COMPANY_KEY = "company";\nexport const MAILBOX_KEY = "mailbox";/);
  });
  it("the page writes its links from looked-up values only: the company that held (a member's own code) and the mailbox the loader accepted", () => {
    const page = readFileSync(join(WEB, "components/group-inbox-page.tsx"), "utf8");
    expect(page).toMatch(/const company = chosenResult && choiceHolds\(chosenResult\) \? chosenResult\.laneId : null;/);
    expect(page).toMatch(/const mailbox = chosenView\?\.chosen \?\? null;/);
  });
  it("BAD samples are caught", () => {
    const GOOD = "const company = group.members.find((m) => typeof m.laneId === 'string' && m.laneId === wanted);\nconst mailbox = mailboxIdOf(query[MAILBOX_KEY]);";
    expect(violations("lib/group-home.ts", GOOD)).toEqual([]);
    expect(violations("lib/group-home.ts", "const company = { laneId: wanted, name: wanted };\nconst mailbox = mailboxIdOf(query[MAILBOX_KEY]);")).toEqual(["the company value is not looked up among the members", "the raw company value is used"]);
    expect(violations("lib/group-home.ts", `${GOOD}\nconst k = { company: wanted };`)).toContain("the raw company value is used");
    expect(violations("lib/group-home.ts", `${GOOD}\nconst href = \`?company=\${wanted}\`;`)).toContain("the raw company value is used");
    expect(violations("lib/group-home.ts", `${GOOD}\nconsole.warn("x", { wanted });`)).toContain("a mailbox or company value reaches a log");
    expect(violations("lib/group-home.ts", GOOD.replace("mailboxIdOf(query[MAILBOX_KEY])", "(query[MAILBOX_KEY] as string)"))).toContain("the mailbox value is not shape-checked");
    expect(violations("components/group-x.tsx", "export const C = (query: any) => query.company;")).toContain("an address value is read outside the reader");
    expect(violations("components/group-x.tsx", "export const C = (query: any) => query[COMPANY_KEY];")).toContain("an address value is read outside the reader");
    expect(violations("lib/group-x.ts", "export const C = (q: any) => q['mailbox'];")).toContain("a key is written outside lib/group-merge.ts");
    expect(violations("components/group-x.tsx", "export const C = ({ read }: any) => read.mailbox;")).toContain("a component reads the raw address");
    expect(violations("lib/group-home.ts", `${GOOD}\nconst { company: c } = query;`)).toContain("the address is destructured");
    expect(violations("lib/group-home.ts", `${GOOD}\nconst c = query[COMPANY_KEY];\nconst x = { laneId: c };`)).toContain("the company value is assigned to another name");
    expect(violations("lib/group-home.ts", `${GOOD}\nconst wanted = query[COMPANY_KEY];`)).toEqual([]);
  });
});

// T-316: "version 1 writes nothing" is now this precise statement. (1) No server action under app/group, no route handler, no fetch in any group file. (2) The only write a group page can lead to is a reply PROPOSAL, made
// by the person's own click and submit in the drawer, through the company route of the row's own lane (`/api/lanes/{laneId}/approvals`, the existing route, whose server side is unchanged and re-checks the lane, the role, the
// connection and the policy). (3) The reply target of a group row is built from the row's own `{ laneId, connectionId, messageId }` and from nothing else. (4) Every other write module stays denied (the deny-list test above).
describe("what a group page can write: a reply proposal through the row's own company (T-316), and the person's own combined summary through the one action file (T-323)", () => {
  const attention = () => readFileSync(join(WEB, "components/group-home-attention.tsx"), "utf8");
  it("the only use-server file under app/group is combined-summary-actions.ts, and there is no route handler", () => {
    for (const rel of rels("app/group")) {
      expect(/["']use server["']/.test(readFileSync(join(WEB, rel), "utf8")), rel).toBe(rel === ACTION_FILE);
      expect(rel, rel).not.toMatch(/(?:^|\/)route\.[tj]sx?$/);
    }
  });
  it("only the attention list mentions the Reply control, the drawer, the reply helper or the approvals route; no group file calls fetch or names an approvals route", () => {
    for (const rel of groupFiles) {
      const text = readFileSync(join(WEB, rel), "utf8");
      const tokens = [...text.matchAll(/\b(ReplyAction|ReplyDrawer|callApprovals|reply-client|reply-drawer|reply-action)\b/g)].map((m) => m[1]);
      if (rel !== "components/group-home-attention.tsx") expect(tokens, rel).toEqual([]);
      expect(text, rel).not.toMatch(/\/approvals\b.*\bfetch\b|\bfetch\s*\(|\/api\/lanes/);
    }
  });
  it("the Reply control on a group row is built from the row's own target and the company's own answer, and from nothing else", () => {
    const text = attention();
    const sf = sourceFile("components/group-home-attention.tsx", text);
    const found: { attrs: string[]; param: string | null; inRows: boolean }[] = [];
    walkNodes(sf, (n) => {
      if (!ts.isJsxSelfClosingElement(n) || n.tagName.getText(sf) !== "ReplyAction") return;
      const attrs = n.attributes.properties.map((a) => (ts.isJsxAttribute(a) ? `${a.name.getText(sf)}=${a.initializer ? a.initializer.getText(sf) : ""}` : a.getText(sf)));
      let arrow: ts.Node | undefined = n;
      while (arrow && !ts.isArrowFunction(arrow)) arrow = arrow.parent;
      const first = arrow && ts.isArrowFunction(arrow) ? arrow.parameters[0]?.name.getText(sf) ?? null : null;
      found.push({ attrs, param: first, inRows: !!arrow });
    });
    // exactly one control, written as `<ReplyAction canReply target={target} drawerTitle={title} />` inside the `reply` arrow whose parameter is `target`: the ids are the ones AttentionRow built from the row
    expect(found).toEqual([{ attrs: ["canReply=", "target={target}", "drawerTitle={title}"], param: "target", inRows: true }]);
    // the title is made from the row's own mailbox and its own company label; the drawer's lane and message come from `target` inside ReplyAction (components/reply-action.tsx)
    expect(text).toMatch(/const title = replyTitle\(row\.mailbox, label\(row\)\);/);
    // the company's answer is looked up by the row's own lane id, and only a "yes" gives the row a control
    expect(text).toMatch(/const own = rights\.get\(row\.laneId\);/);
    expect(text).toMatch(/own\?\.canReply \? \{ reply:/);
    // nothing about the address, another row, the group or storage takes part
    for (const token of ["useParams", "usePathname", "searchParams", "params", "sessionStorage", "localStorage", "location", "group.lanes", "merged.rows["]) expect(text, token).not.toContain(token);
  });
  it("no group file names the approvals module or its dependencies; the one file that hands the group a reply check passes on the fact reader only", () => {
    for (const rel of groupFiles) expect(readFileSync(join(WEB, rel), "utf8"), rel).not.toMatch(/@nichols\/approvals|\b(?:approvalsDeps|jobRpc|prepareEmailWrite|mailboxAllowed|laneMailboxes)\b/);
    const live = readFileSync(join(WEB, "lib/reply-microsoft-live.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect([...live.matchAll(/approvalsDeps(\.\w+)?/g)].map((m) => m[0])).toEqual(["approvalsDeps", "approvalsDeps.readFacts"]); // the import, and the one member handed on
    expect(live).not.toMatch(/\bimport\s*\(|require\s*\(/);
  });
  // T-374 / T-375 (security review M1): the two files the group panes now reach that name the approvals module. The reach walk does not follow `@nichols/approvals/*`, so what they take from it is pinned here by text:
  // facts and role lists only. A call that approves, executes or sends added to either file fails this test.
  it("the compose slot and the Teams conversation side take only facts and role lists from the approvals module", () => {
    const strip = (rel: string) => readFileSync(join(WEB, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const specifiers = (text: string) => [...text.matchAll(/["']@nichols\/approvals[^"']*["']/g)].map((m) => m[0].slice(1, -1)).sort();
    const slot = strip("components/compose-slot.tsx");
    expect(specifiers(slot)).toEqual(["@nichols/approvals/wire"]);
    expect(slot).toMatch(/const \{ approvalsDeps \} = await import\("@nichols\/approvals\/wire"\);/);
    expect([...slot.matchAll(/approvalsDeps(\.\w+)?/g)].map((m) => m[0])).toEqual(["approvalsDeps", "approvalsDeps"]); // the import, and the one hand-on to the write-grant check
    expect(slot).toMatch(/replyableMicrosoftConnections\(approvalsDeps, laneId,/);
    const chats = strip("components/messages-chats.tsx");
    expect(specifiers(chats)).toEqual(["@nichols/approvals/server", "@nichols/approvals/wire"]);
    expect(chats).toMatch(/import \{ approvalsDeps \} from "@nichols\/approvals\/wire";/);
    expect(chats).toMatch(/import \{ WRITE_ROLES \} from "@nichols\/approvals\/server";/);
    expect([...chats.matchAll(/approvalsDeps(\.\w+)?/g)].map((m) => m[0])).toEqual(["approvalsDeps", "approvalsDeps.readFacts"]); // the import, and the one member used
    for (const text of [slot, chats]) expect(text).not.toMatch(/approveAndExecute|sendTeamsMessage|prepareEmailWrite|\bjobRpc\b|\bmailboxAllowed\b|\blaneMailboxes\b/);
  });
  it("the Reply control is drawn only after the person's own click: no group file starts a proposal, a draft or a send by itself", () => {
    for (const rel of groupFiles) expect(readFileSync(join(WEB, rel), "utf8"), rel).not.toMatch(/propose_reply|draft_reply|reply_context|approve_and_execute|\bapprove\b\s*:/);
  });
});

describe("the only server action under app/group is combined-summary-actions.ts (T-323, spec 6.7 items 1 to 6)", () => {
  const real = (rel: string) => readFileSync(join(WEB, rel), "utf8");
  const sf = (text: string) => sourceFile(ACTION_FILE, text);
  const read = (files: Record<string, string>) => (p: string) => files[p] ?? null;
  const ACTION_TEXT = real(ACTION_FILE);

  it("item 1: the file is pinned by exact path next to the sign-out; the deny pattern is unchanged and still denies every other -actions file, also under app/group", () => {
    expect(SERVER_ACTION_REACH_ALLOW).toEqual(["app/sign-in/actions.ts", ACTION_FILE]);
    expect(ACTION_FILE).toBe("app/group/combined-summary-actions.ts");
    // the pattern itself matches the file (it is let through by path, in the reach walk, not by loosening the pattern) and every other -actions file
    for (const p of [ACTION_FILE, "app/group/other-actions.ts", "app/group/combined-summary-actions.tsx", "lib/combined-summary-actions.ts", "app/[laneId]/briefing-actions.ts", "app/x/combined-summary-actions.ts"]) expect(WRITE_MODULE_DENY.test(p), p).toBe(true);
    expect(WRITE_MODULE_DENY.source).toContain("[\\w-]+-actions");
    const files = { "components/group-home-combined-summary.tsx": 'import { combinedSummaryState } from "@/app/group/combined-summary-actions";', [ACTION_FILE]: '"use server";\nexport async function combinedSummaryState() {}' };
    const walk = (start: string, text: string, extra: Record<string, string> = {}) => reachableForbidden(start, text, read({ ...files, ...extra }));
    // the card reads the state: allowed. Everything else is reported.
    expect(walk("components/group-home-combined-summary.tsx", files["components/group-home-combined-summary.tsx"])).toEqual([]);
    for (const [start, text] of [
      ["app/group/calendar/page.tsx", 'import { combinedSummaryState } from "@/app/group/combined-summary-actions";'],
      ["components/group-home-attention.tsx", 'import { combinedSummaryState } from "@/app/group/combined-summary-actions";'],
      ["components/group-home-combined-summary.tsx", 'import { ensureCombinedSummary } from "@/app/group/combined-summary-actions";'],
      ["components/group-home-combined-summary.tsx", 'import { combinedSummaryState as s } from "@/app/group/combined-summary-actions";\nimport * as a from "@/app/group/combined-summary-actions";'],
      ["components/group-home-combined-summary.tsx", 'import a from "@/app/group/combined-summary-actions";'],
      ["components/group-home-combined-summary.tsx", 'export { combinedSummaryState } from "@/app/group/combined-summary-actions";'],
      ["lib/group-x.ts", 'import { combinedSummaryState } from "@/app/group/combined-summary-actions";'],
    ] as const) expect(walk(start, text), `${start}: ${text}`).not.toEqual([]);
    // a group page that imports the card (which imports the action) is still outside the allowed roots, so group Calendar, Inbox, Finance, Messages and Contacts stay clear of the action
    expect(walk("app/group/calendar/page.tsx", 'import { GroupCombinedSummary } from "@/components/group-home-combined-summary";', { "components/group-home-combined-summary.tsx": files["components/group-home-combined-summary.tsx"] })).not.toEqual([]);
    expect(walk("app/group/page.tsx", 'import { GroupCombinedSummary } from "@/components/group-home-combined-summary";', { "components/group-home-combined-summary.tsx": files["components/group-home-combined-summary.tsx"] })).toEqual([]);
    // another file under app/group that is a use-server file is reported, and so is another -actions file
    expect(walk("app/group/page.tsx", 'import { a } from "@/app/group/other-actions";', { "app/group/other-actions.ts": '"use server";\nexport async function a() {}' })).not.toEqual([]);
    expect(walk("app/group/page.tsx", 'import { a } from "@/lib/x-actions";', { "lib/x-actions.ts": "export const a = 1;" })).not.toEqual([]);
    // the real graph of the real roots is clean (the whole-graph test above walks every group file)
    for (const root of ACTION_REACH_ROOTS) expect(reachableForbidden(root, real(root), (p) => (existsSync(join(WEB, p)) && statSync(join(WEB, p)).isFile() ? readFileSync(join(WEB, p), "utf8") : null)), root).toEqual([]);
  });

  it("item 2: the exports are exactly the three names, each async and taking NO parameter; each of a fourth export, a renamed one, a parameter, a default export, a re-export and a missing directive fails", () => {
    expect(ACTION_EXPORTS).toEqual(["ensureCombinedSummary", "regenerateCombinedSummary", "combinedSummaryState"]);
    expect(actionFileViolations(sf(ACTION_TEXT))).toEqual([]);
    const ok = (extra = "") => `"use server";\nexport async function ensureCombinedSummary() { return 1; }\nexport async function regenerateCombinedSummary() { return 1; }\nexport async function combinedSummaryState() { return 1; }\n${extra}`;
    expect(actionFileViolations(sf(ok()))).toEqual([]);
    const bad: [string, string][] = [
      ["a fourth export", ok("export async function more() {}")],
      ["a renamed export", ok().replace("combinedSummaryState", "combinedState")],
      ["a missing export", ok().replace("export async function combinedSummaryState() { return 1; }\n", "")],
      ["a parameter (a lane from the client)", ok().replace("ensureCombinedSummary()", "ensureCombinedSummary(laneId: string)")],
      ["an optional parameter", ok().replace("regenerateCombinedSummary()", "regenerateCombinedSummary(flag?: boolean)")],
      ["a rest parameter", ok().replace("combinedSummaryState()", "combinedSummaryState(...a: unknown[])")],
      ["a default export", ok("export default async function () {}")],
      ["a default export of a name", ok("async function d() {}\nexport default d;")],
      ["a re-export", ok('export { x } from "@/lib/x";')],
      ["export *", ok('export * from "@/lib/x";')],
      ["an exported name list", ok("const z = 1;\nexport { z };")],
      ["an exported constant", ok("export const z = 1;")],
      ["an exported class", ok("export class Z {}")],
      ["a non-async export", ok().replace("export async function combinedSummaryState", "export function combinedSummaryState")],
      ["no use server directive", ok().replace('"use server";\n', "")],
      ["an export through a function expression", ok().replace("export async function combinedSummaryState() { return 1; }", "export const combinedSummaryState = async () => 1;")],
      ["arguments read in an action (a client value without a parameter)", ok().replace("export async function ensureCombinedSummary() { return 1; }", "export async function ensureCombinedSummary() { const lane = arguments[0]; return lane; }")],
      ["arguments in a helper", ok("function h() { return arguments.length; }")],
      ["apply on an export", ok("void ensureCombinedSummary.apply(null, [1]);")],
      ["call on an export", ok("void regenerateCombinedSummary.call(null, 1);")],
    ];
    for (const [name, text] of bad) expect(actionFileViolations(sf(text)), name).not.toEqual([]);
    // the same checks run in the group scan of the real path
    expect(scanGroupSource(ACTION_FILE, ok("export async function more() {}")).some((m) => /exports/.test(m))).toBe(true);
    // type-only exports stay free (a "use server" file may not export values other than async functions; a type is erased)
    expect(actionFileViolations(sf(ok("export type T = number;")))).toEqual([]);
  });

  it("item 3: the action file's imports are the pinned `action` list and nothing else; each extra import fails", () => {
    expect(kindOf(ACTION_FILE)).toBe("action");
    expect(importViolations(ACTION_FILE, ACTION_TEXT)).toEqual([]);
    const head = 'import { guards } from "@/lib/guards";\n';
    for (const [name, line] of [
      ["the model module", 'import { getLLMProvider } from "@nichols/ai/config";'],
      ["a briefing action", 'import { ensureFreshBriefing } from "@/app/[laneId]/briefing-actions";'],
      ["the headers", 'import { cookies } from "next/headers";'],
      ["the lane list reader of another file", 'import { laneGate } from "@/lib/lane-modules";'],
      ["a second name from the run", 'import { runCombinedSummary } from "@/lib/combined-summary-run";'],
      ["the reader", 'import { combinedEligible } from "@/lib/combined-summary";'],
      ["a second name from guards", 'import { guardsFor } from "@/lib/guards";'],
      ["the group reader", 'import { readCombined } from "@/lib/group-home";'],
      ["a namespace import of next/server", 'import * as s from "next/server";'],
      ["connection from next/server", 'import { connection } from "next/server";'],
    ] as const) expect([...importViolations(ACTION_FILE, head + line), ...scanGroupSource(ACTION_FILE, head + line)].length, name).toBeGreaterThan(0);
    // no other group file is of the `action` kind
    for (const rel of groupFiles) if (rel !== ACTION_FILE) expect(kindOf(rel), rel).not.toBe("action");
    // and no other kind may import the run's names or `after`
    for (const kind of Object.keys(IMPORT_ALLOW) as GroupKind[]) if (kind !== "action") expect(Object.keys(IMPORT_ALLOW[kind]), kind).not.toContain("lib/combined-summary-run");
  });

  it("item 4: the run stays a non-group file; no group file but the action file imports it, and the walk does not go into it", () => {
    expect(isGroupPath(RUN_FILE)).toBe(false);
    expect(RUN_IMPORTERS).toEqual({ [ACTION_FILE]: ["combinedSummaryPoll", "startCombinedSummary"] });
    for (const rel of groupFiles) {
      const text = real(rel);
      const hits = importsOf(sourceFile(rel, text)).imports.filter((i) => resolveSpecifier(rel, i.spec) === RUN_FILE.replace(/\.ts$/, ""));
      expect(hits.length > 0, rel).toBe(rel === ACTION_FILE);
    }
    for (const [start, text] of [
      ["components/group-home-combined-summary.tsx", 'import { startCombinedSummary } from "@/lib/combined-summary-run";'],
      ["components/combined-summary-auto.tsx", 'import { combinedSummaryPoll } from "@/lib/combined-summary-run";'],
      ["lib/group-home.ts", 'import { startCombinedSummary } from "@/lib/combined-summary-run";'],
      ["app/group/page.tsx", 'import { x } from "@/lib/helper";'],
    ] as const) {
      const files = { "lib/combined-summary-run.ts": 'import { getLLMProvider } from "@nichols/ai/config";\nexport const startCombinedSummary = 1;', "lib/helper.ts": 'import { r } from "@/lib/combined-summary-run";' };
      expect(reachableForbidden(start, text, read(files)).length + importViolations(start, text).length, `${start}: ${text}`).toBeGreaterThan(0);
    }
    // the one edge (action file -> run, with its two names) is clean and is not walked into; another name or a re-export is reported
    const run = { "lib/combined-summary-run.ts": 'import { getLLMProvider } from "@nichols/ai/config";\nexport const x = 1;', "lib/guards.ts": "export const guards = 1;" };
    expect(reachableForbidden(ACTION_FILE, '"use server";\nimport { startCombinedSummary, combinedSummaryPoll } from "@/lib/combined-summary-run";', read(run))).toEqual([]);
    expect(reachableForbidden(ACTION_FILE, '"use server";\nimport { runCombinedSummary } from "@/lib/combined-summary-run";', read(run))).not.toEqual([]);
    expect(reachableForbidden(ACTION_FILE, '"use server";\nexport { startCombinedSummary } from "@/lib/combined-summary-run";', read(run))).not.toEqual([]);
    // the T-322 import-graph test polices the run's own graph
    expect(existsSync(join(WEB, "tests/combined-summary-structure.test.ts"))).toBe(true);
  });

  it("item 5: a group page writes nothing but (a) a reply proposal through the row's own company route and (b) the person's own combined summary through the one action file; no fetch and no route handler anywhere", () => {
    for (const rel of groupFiles) {
      const text = real(rel);
      expect(text, rel).not.toMatch(/\bfetch\s*\(|\/api\/lanes/);
      expect(rel, rel).not.toMatch(/(?:^|\/)route\.[tj]sx?$/);
    }
    // the action calls nothing else that writes: no approvals module, no connector, no service client, no direct query, no reply module
    expect(ACTION_TEXT).not.toMatch(/@nichols\/approvals|@nichols\/connectors|service_role|\.rpc\(|\.from\(|\.schema\(|reply-|briefing-actions|fetch\s*\(/);
    // exactly the reply edges (T-316) and these action edges are the ways to write; the reply edges are unchanged
    expect(Object.keys(REPLY_REACH_ALLOW)).toEqual(["components/group-home-attention.tsx", "components/reply-action.tsx", "components/reply-drawer.tsx"]);
    expect(ACTION_REACH_ROOTS).toEqual(["app/group/page.tsx", "components/group-home-combined-summary.tsx", "components/combined-summary-auto.tsx", "components/combined-summary-menu.tsx"]);
    // the other group pages never import the card, the clients or the action (a plain text check on top of the walk)
    for (const rel of groupFiles) {
      if (rel === "app/group/page.tsx" || [ACTION_FILE, ...Object.keys(ACTION_REACH_ALLOW)].includes(rel)) continue;
      expect(real(rel), rel).not.toMatch(/combined-summary-(?:actions|auto|menu)|CombinedSummary(?:Auto|Menu)|\b(?:ensureCombinedSummary|regenerateCombinedSummary|combinedSummaryState)\b/);
    }
  });

  it("item 6: no group file imports @nichols/ai; the auto component imports only the action file, React and next/navigation; only three files import the action file, each with its names", () => {
    for (const rel of groupFiles) for (const i of importsOf(sourceFile(rel, real(rel))).imports) expect(AI_OR_CONNECTOR_IMPORT.test(i.spec), `${rel}: ${i.spec}`).toBe(false);
    for (const rel of ["components/combined-summary-auto.tsx", "components/combined-summary-menu.tsx"]) {
      const specs = importsOf(sourceFile(rel, real(rel))).imports.filter((i) => !i.typeOnly).map((i) => i.spec).sort();
      expect(specs, rel).toEqual(["@/app/group/combined-summary-actions", "next/navigation", "react"]);
      expect(importViolations(rel, real(rel)), rel).toEqual([]);
      expect(scanGroupSource(rel, real(rel)), rel).toEqual([]);
    }
    // the importers of the action file, with the names each imports (value names only)
    const importers: Record<string, string[]> = {};
    for (const rel of groupFiles) {
      for (const i of importsOf(sourceFile(rel, real(rel))).imports) if (!i.typeOnly && resolveSpecifier(rel, i.spec) === ACTION_FILE.replace(/\.ts$/, "")) importers[rel] = [...(importers[rel] ?? []), ...i.names].sort();
    }
    expect(importers).toEqual({
      "components/group-home-combined-summary.tsx": ["combinedSummaryState"],
      "components/combined-summary-auto.tsx": ["combinedSummaryState", "ensureCombinedSummary"],
      "components/combined-summary-menu.tsx": ["combinedSummaryState", "regenerateCombinedSummary"],
    });
    // bad samples
    const auto = "components/combined-summary-auto.tsx";
    for (const [name, text] of [
      ["the model module", 'import { getLLMProvider } from "@nichols/ai/config";'],
      ["the model module (type of value)", 'import { x } from "@nichols/ai";'],
      ["the run", 'import { startCombinedSummary } from "@/lib/combined-summary-run";'],
      ["another action name (the menu's)", 'import { regenerateCombinedSummary } from "@/app/group/combined-summary-actions";'],
      ["a namespace of the action file", 'import * as a from "@/app/group/combined-summary-actions";'],
      ["a second library", 'import clsx from "clsx";'],
      ["next/link", 'import Link from "next/link";'],
      ["fetch", "export const f = () => fetch('/x');"],
    ] as const) expect([...importViolations(auto, text), ...scanGroupSource(auto, text)].length, name).toBeGreaterThan(0);
    const menu = "components/combined-summary-menu.tsx";
    expect(importViolations(menu, 'import { ensureCombinedSummary } from "@/app/group/combined-summary-actions";').length).toBeGreaterThan(0);
    const card = "components/group-home-combined-summary.tsx";
    expect(importViolations(card, 'import { regenerateCombinedSummary } from "@/app/group/combined-summary-actions";').length).toBeGreaterThan(0);
    expect(importViolations("components/group-home-attention.tsx", 'import { combinedSummaryState } from "@/app/group/combined-summary-actions";').length).toBeGreaterThan(0);
    expect(importViolations("components/group-home-calendar.tsx", 'import { combinedSummaryState } from "@/app/group/combined-summary-actions";').length).toBeGreaterThan(0);
    // the BANNED `-actions` pattern still bans it for a file that may not import it
    expect(scanGroupSource("components/group-home-calendar.tsx", 'import { combinedSummaryState } from "@/app/group/combined-summary-actions";')).toContain("banned import @/app/group/combined-summary-actions");
    // the two client components are scanned as group files
    for (const rel of EXTRA_GROUP_FILES) expect(groupFiles, rel).toContain(rel);
  });
});

describe("pages, loading boundaries and the proxy's list cannot drift", () => {
  const pages = rels("app/group").filter((r) => r.endsWith("/page.tsx"));
  const urlOf = (r: string) => "/" + r.replace(/^app\//, "").replace(/\/page\.tsx$/, "");
  // T-373: the pages of the Mail layout's `@reader` slot are not URLs of their own (the slot shares the address of the list); the reader's real address is checked by `groupPathAllowed` (packages/ui) and below.
  const slotPages = pages.filter((r) => r.includes("/@"));
  const real = pages.filter((r) => !r.includes("[...rest]") && !r.includes("/@"));

  it("every allowed group path has a page, and every page (but the catch-all) is on the allowed list", () => {
    expect(real.map(urlOf).sort()).toEqual([...groupPagePaths()].sort());
  });
  it("the only other page is the catch-all that answers 404", () => {
    expect(pages.filter((r) => r.includes("[...rest]"))).toEqual(["app/group/[...rest]/page.tsx"]);
    const calls: string[] = [];
    walkNodes(sourceFile("page.tsx", readFileSync(join(WEB, "app/group/[...rest]/page.tsx"), "utf8")), (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) calls.push(n.expression.text);
    });
    expect(calls.indexOf("loadGroup")).toBeGreaterThan(-1);
    expect(calls.indexOf("notFound")).toBeGreaterThan(calls.indexOf("loadGroup"));
  });
  it("every group page (except the catch-all) has a sibling loading.tsx", () => {
    for (const r of real) expect(existsSync(join(WEB, r.replace(/page\.tsx$/, "loading.tsx"))), r).toBe(true);
  });
  it("T-373: the only slot pages are the Mail pane's three (empty pane, and the open mail, which has a loading boundary and an error boundary)", () => {
    expect(slotPages.sort()).toEqual(["app/group/inbox/@reader/[laneId]/[messageId]/page.tsx", "app/group/inbox/@reader/page.tsx", READER_PAGE_MSG, "app/group/messages/@reader/page.tsx"]); // T-401: and the same two under Messages
    expect(existsSync(join(WEB, "app/group/inbox/@reader/[laneId]/[messageId]/loading.tsx"))).toBe(true);
    expect(existsSync(join(WEB, "app/group/inbox/@reader/[laneId]/[messageId]/error.tsx"))).toBe(true);
    expect(groupPathAllowed("/group/inbox/AA/abc")).toBe(true);
  });
});

// T-373 (D-115): the reader page is the ONE group file that reads the lane code of an address, and only to LOOK IT UP among the group's members. This is the test of that rule, with BAD samples proving each evasion is still caught.
describe("T-373: the reader page looks the lane code up among the members and reads a mail only through the company's read part", () => {
  const readReal = (p: string) => (existsSync(join(WEB, p)) && statSync(join(WEB, p)).isFile() ? readFileSync(join(WEB, p), "utf8") : null);
  const reader = () => readFileSync(join(WEB, READER_PAGE), "utf8");
  /** Uses of the raw `laneId` variable: not a property (`m.laneId`), not an object key (`laneId: code`). Exactly two are allowed: the destructuring of `params` and the member lookup. */
  const rawUses = (t: string) => [...t.matchAll(/(?<![.\w])laneId(?![\w])(?!\s*(?::|=(?!=)))/g)].length;
  const readerViolations = (text: string): string[] => {
    const out: string[] = [];
    const at = ["await loadGroup()", "group.members.find((m) => m.laneId === laneId)", "notFound()", "<ModuleGate", "<MailRead"].map((k) => text.indexOf(k));
    if (at.some((i) => i < 0) || at.some((v, i) => i > 0 && v <= (at[i - 1] as number))) out.push("the checks are not in order: loadGroup, member lookup, notFound, ModuleGate, MailRead");
    if (rawUses(text) !== 2) out.push("the address's lane code is used other than in the member lookup");
    return out;
  };

  it("the real reader page: checks in order, the raw code only in the lookup, the scan and the reach are clean", () => {
    expect(readerViolations(reader())).toEqual([]);
    expect(scanGroupSource(READER_PAGE, reader())).toEqual([]);
    expect(reachableForbidden(READER_PAGE, reader(), readReal)).toEqual([]);
    expect(reader()).toMatch(/<ModuleGate module="comms" params=\{Promise\.resolve\(\{ laneId: code \}\)\}>/);
    expect(reader()).toMatch(/params=\{Promise\.resolve\(\{ laneId: code, messageId \}\)\}/);
  });

  it("the read part is reached from the reader page only, and it reaches no compose, reply or approvals module", () => {
    const text = (rel: string) => readFileSync(join(WEB, rel), "utf8");
    const specs = importSpecifiers(text(MAIL_READ_FILE), MAIL_READ_FILE);
    expect(specs.filter((x) => /mail-compose|\/reply|approvals|message-page/.test(x))).toEqual([]);
    expect(IMPORT_ALLOW_FILE[READER_PAGE]).not.toHaveProperty("components/message-page");
  });

  it("BAD samples are caught", () => {
    const good = reader();
    // a second group page that takes params
    expect(scanGroupSource("app/group/contacts/page.tsx", "export default async function P({ params }: { params: Promise<unknown> }) { return params; }")).toEqual(expect.arrayContaining(["request or storage token params", "a page or layout under app/group takes more than children"]));
    expect(scanGroupSource("app/group/inbox/other/page.tsx", "export default async function P({ params }: { params: Promise<unknown> }) { return params; }")).toContain("request or storage token params");
    // the reader page importing mail-compose, reply, message-page or the approvals module
    for (const [spec, name] of [["@/components/mail-compose", "MailCompose"], ["@/lib/reply", "replyAllRecipients"], ["@/components/message-page", "MessagePage"], ["@/components/reply-action", "ReplyAction"], ["@nichols/approvals/wire", "approvalsDeps"]] as const) {
      const bad = `import { ${name} } from "${spec}";\n${good}`;
      expect([...importViolations(READER_PAGE, bad), ...scanGroupSource(READER_PAGE, bad)].length, spec).toBeGreaterThan(0);
    }
    // the same, one file further away: the read part itself must never lead there
    const files: Record<string, string> = { [MAIL_READ_FILE]: 'import { MailCompose } from "./mail-compose";', "components/mail-compose.tsx": "export const MailCompose = 1;" };
    expect(reachableForbidden(READER_PAGE, 'import { MailRead } from "@/components/mail-read";', (p) => files[p] ?? null).join("|")).toContain("components/mail-compose.tsx");
    // another group file reaching the read part (and so `readBody`), by any import form
    const real = (p: string) => readReal(p);
    for (const [start, src] of [
      ["app/group/messages/page.tsx", 'import { MailRead } from "@/components/mail-read";'],
      ["app/group/inbox/page.tsx", 'import { MailRead } from "@/components/mail-read";'],
      ["components/group-inbox-page.tsx", 'import { MailRead } from "@/components/mail-read";'],
      [READER_PAGE, 'import { MessageBody } from "@/components/mail-read";'],
      [READER_PAGE, 'import * as m from "@/components/mail-read";'],
      [READER_PAGE, 'export { MailRead } from "@/components/mail-read";'],
    ] as const) expect(reachableForbidden(start, src, real).join("|"), `${start}: ${src}`).toContain(MAIL_READ_FILE);
    expect(reachableForbidden("app/group/messages/page.tsx", 'import { readBody } from "@nichols/connectors/facade";', real)).toEqual([]); // a group file's own connector import is the import allow-list's business (below), not the reach walk's
    expect(scanGroupSource("app/group/messages/page.tsx", 'import { readBody } from "@nichols/connectors/facade";')).toContain("banned import @nichols/connectors/facade");
    // the reader page using the address's code without the member lookup
    expect(readerViolations(good.replace("laneId: code, messageId", "laneId, messageId"))).toContain("the address's lane code is used other than in the member lookup");
    expect(readerViolations(good.replace("group.members.find((m) => m.laneId === laneId)", "{ laneId, name: laneId }"))).not.toEqual([]);
    expect(readerViolations(good.replace("  if (!member) notFound();\n", ""))).not.toEqual([]);
    expect(readerViolations(good.replace("<ModuleGate", "<Fragment").replace("</ModuleGate>", "</Fragment>"))).not.toEqual([]); // the company's own gate must stay in front of the read
    expect(readerViolations(good.replace("await loadGroup()", "await somethingElse()"))).not.toEqual([]);
  });

  // T-374: the reader page may reach the company's Reply slot, by exactly its edge; every other way to the slot, the composer or the writers is still refused.
  it("T-374: the Reply slot is reached from the reader page only, by its exact names; any other way is reported", () => {
    const real = (p: string) => readReal(p);
    // the real graph is clean and does reach the composer (so the edges are really walked)
    expect(reachableForbidden(READER_PAGE, reader(), real)).toEqual([]);
    expect(reader()).toMatch(/import \{ ComposeSlot, composeModeOf \} from "@\/components\/compose-slot";/);
    expect(reader()).not.toMatch(/message-page/);
    const slot = (names: string) => `import { ${names} } from "@/components/compose-slot";`;
    for (const [start, src] of [
      ["app/group/messages/page.tsx", slot("ComposeSlot")], // another group file
      ["app/group/inbox/page.tsx", slot("ComposeSlot")],
      ["components/group-inbox-page.tsx", slot("ComposeSlot")],
      ["components/group-home-attention.tsx", slot("ComposeSlot")],
      [READER_PAGE, slot("ComposeSlot, COMPOSE_LIMIT_MS")], // another name
      [READER_PAGE, slot("COMPOSE_LIMIT_MS")],
      [READER_PAGE, 'import * as s from "@/components/compose-slot";'], // namespace
      [READER_PAGE, 'import s from "@/components/compose-slot";'], // default
      [READER_PAGE, 'export { ComposeSlot } from "@/components/compose-slot";'], // re-export
      [READER_PAGE, 'export * from "@/components/compose-slot";'],
      [READER_PAGE, 'const s = await import("@/components/compose-slot");'], // dynamic with a literal
    ] as const) expect(reachableForbidden(start, src, real).join("|"), `${start}: ${src}`).toMatch(/compose-slot|message-page|mail-compose/);
    // message-page.tsx (the company's whole page, which re-exports the read part and the slot) stays unreachable, and so does the composer directly, from the reader page and from any other group file
    for (const [start, src] of [
      [READER_PAGE, 'import { ComposeSlot } from "@/components/message-page";'],
      [READER_PAGE, 'import { MailCompose } from "@/components/mail-compose";'],
      [READER_PAGE, 'import { callApprovals } from "@/lib/reply-client";'],
      [READER_PAGE, 'import { replyAllRecipients } from "@/lib/reply";'],
      ["app/group/messages/page.tsx", 'import { MailCompose } from "@/components/mail-compose";'],
      ["app/group/page.tsx", 'import { MailCompose } from "@/components/mail-compose";'],
    ] as const) expect(reachableForbidden(start, src, real).join("|"), `${start}: ${src}`).not.toBe("");
    // the slot may import the composer only as `MailCompose`; and the composer only the two named write-named files with their names
    const files: Record<string, string> = {
      [COMPOSE_SLOT_FILE]: 'import { MailCompose } from "./mail-compose";',
      "components/mail-compose.tsx": 'import { callApprovals, send } from "@/lib/reply-client"; import { mailComposeDrafts } from "@/lib/mail-compose-drafts"; import { x } from "@/lib/reply-action";',
      "lib/reply-client.ts": "export const callApprovals = 1;",
      "lib/mail-compose-drafts.ts": "export const mailComposeDrafts = 1;",
      "lib/reply-action.ts": "export const x = 1;",
    };
    const bad = reachableForbidden(READER_PAGE, slot("ComposeSlot"), (p) => files[p] ?? null).join("|");
    expect(bad).toContain("lib/reply-client.ts");
    expect(bad).toContain("lib/reply-action.ts");
    expect(bad).not.toContain("lib/mail-compose-drafts.ts");
    expect(reachableForbidden(READER_PAGE, slot("ComposeSlot"), (p) => (p === COMPOSE_SLOT_FILE ? 'import { MailCompose, other } from "./mail-compose";' : (files[p] ?? null))).join("|")).toContain("components/mail-compose.tsx");
    // the reply chain of group Home does not open the slot's edges, and the slot's edges do not open the reply chain
    expect(reachableForbidden("components/group-home-attention.tsx", readReal("components/group-home-attention.tsx") ?? "", real)).toEqual([]);
    expect(reachableForbidden(READER_PAGE, 'import { ReplyAction } from "@/components/reply-action";', real).join("|")).toContain("components/reply-action.tsx");
    // the compose-slot file itself must keep the model module and the approvals writers out of the group's graph (the reason for the split)
    expect(readFileSync(join(WEB, COMPOSE_SLOT_FILE), "utf8")).not.toMatch(/from "@\/lib\/reply"/);
  });
});

// T-375 (D-116): the group Teams page draws the company's own conversation pane and Send box. ONE non-group file is the door (components/chat-side-pane.tsx); every edge below it is named, and every other way is still refused.
describe("T-375: the group Teams pane reaches the company's conversation side, Send box and read marker only along its named edges", () => {
  const readReal = (p: string) => (existsSync(join(WEB, p)) && statSync(join(WEB, p)).isFile() ? readFileSync(join(WEB, p), "utf8") : null);
  const pageText = () => readFileSync(join(WEB, "components/group-messages-page.tsx"), "utf8");
  const pane = (names: string) => `import { ${names} } from "@/components/chat-side-pane";`;

  it("the real group Messages page and component are clean, and the walk really reaches the Send box (the edges are walked)", () => {
    for (const start of PANE_ROOTS) expect(reachableForbidden(start, readReal(start) ?? "", readReal), start).toEqual([]);
    // the same walk with ONE edge removed reports the Send box: so the walk does reach it
    const fake = (p: string) => (p === "components/messages-chats.tsx" ? (readReal(p) ?? "").replace(/import \{ Composer, SendScope \} from "\.\/messages-send";/, 'import { Composer, SendScope, extra } from "./messages-send";') : readReal(p));
    expect(reachableForbidden("components/group-messages-page.tsx", pageText(), fake).join("|")).toContain("components/messages-send.tsx");
  });

  it("the door: only the group Messages component, only those names, no namespace, default, re-export or dynamic form", () => {
    for (const [start, src] of [
      ["app/group/inbox/page.tsx", pane("MessagesPane")], // another group file
      ["components/group-inbox-page.tsx", pane("MessagesPane")],
      ["app/group/page.tsx", pane("MessagesPane")],
      [READER_PAGE, pane("MessagesPane")], // the Mail reader's family is not this one
      ["components/group-messages-page.tsx", pane("MessagesPane, MessagesLiveProvider")], // another name
      ["components/group-messages-page.tsx", 'import * as m from "@/components/chat-side-pane";'],
      ["components/group-messages-page.tsx", 'import m from "@/components/chat-side-pane";'],
      ["components/group-messages-page.tsx", 'export { MessagesPane } from "@/components/chat-side-pane";'],
      ["components/group-messages-page.tsx", 'export * from "@/components/chat-side-pane";'],
    ] as const) expect(reachableForbidden(start, src, readReal).join("|"), `${start}: ${src}`).toContain(MESSAGES_PANE_FILE);
    // the pane's own start is the page or its component: a lib file or any other component cannot start the walk at the door
    expect(IMPORT_ALLOW_FILE["components/group-messages-page.tsx"]).toEqual({ "components/chat-side-pane": ["MessagesPane", "MessagesPaneEmpty", "MessagesPaneFrame"] });
  });

  it("nothing below the door can be imported straight from a group file: the conversation side, the Send box, its helpers, the client part with MarkRead, the live provider", () => {
    for (const [spec, name] of [
      ["@/components/messages-chats", "ChatsWorkspace"],
      ["@/components/messages-chats", "ConversationSide"],
      ["@/components/messages-send", "Composer"],
      ["@/components/messages-client", "MarkRead"],
      ["@/lib/teams-send-view", "loadSendView"],
      ["@/lib/teams-send-text", "sendTextHash"],
      ["@/lib/teams-send-marker", "putMarker"],
    ] as const) {
      const src = `import { ${name} } from "${spec}";`;
      expect(reachableForbidden("components/group-messages-page.tsx", src, readReal).join("|"), spec).not.toBe("");
      expect(reachableForbidden("app/group/inbox/page.tsx", src, readReal).join("|"), spec).not.toBe("");
      expect([...importViolations("components/group-messages-page.tsx", src)].length, spec).toBeGreaterThan(0);
    }
  });

  it("below the door every edge is exact: another name from the Send box, a second importer, a re-export, or the read-marker write is reported", () => {
    const withChats = (edit: (t: string) => string) => (p: string) => (p === "components/messages-chats.tsx" ? edit(readReal(p) ?? "") : readReal(p));
    const run = (read: (p: string) => string | null) => reachableForbidden("components/group-messages-page.tsx", pageText(), read).join("|");
    expect(run(readReal)).toBe("");
    expect(run(withChats((t) => `${t}\nimport { sendTextHash } from "@/lib/teams-send-text";`))).toContain("lib/teams-send-text.ts"); // a second, unnamed edge
    expect(run(withChats((t) => `${t}\nexport { Composer } from "./messages-send";`))).toContain("components/messages-send.tsx"); // a re-export
    expect(run(withChats((t) => `${t}\nimport * as send from "./messages-send";`))).toContain("components/messages-send.tsx"); // a namespace
    expect(run(withChats((t) => `${t}\nimport { markRead } from "@/lib/teams-reads";`))).toContain("markRead"); // the database write stays denied by name
    expect(run(withChats((t) => `${t}\nimport { sendReply } from "@/lib/reply-client";`))).toContain("lib/reply-client.ts"); // the Mail composer's client is not on this family's edges
    expect(run(withChats((t) => `${t}\nimport { x } from "@/components/reply-action";`))).toContain("components/reply-action.tsx");
    expect(run(withChats((t) => `${t}\nimport { x } from "@/components/mail-compose";`))).toContain("components/mail-compose.tsx");
  });

  it("the page draws only the pane's three names, never another company's code from the address, and its row links are built from accepted values", () => {
    const t = pageText();
    expect(t).toMatch(/import \{ MessagesPane, MessagesPaneEmpty, MessagesPaneFrame \} from "\.\/chat-side-pane";/);
    expect(t).toMatch(/const open = openChatOf\(merged\.map\(/);
    expect(t).toMatch(/laneId=\{openCompany\.laneId\}/); // the company of the pane is the row's own, looked up among the reads' companies
    expect(t).not.toMatch(/query\.(lane|laneId|company)\b.*MessagesPane|laneId=\{(query|choice)/);
  });
});
