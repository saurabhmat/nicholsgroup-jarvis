// Monday.com connector constants (T-378; docs/specs/tasks-monday.md 6, 7). Provider facts only: nothing company-specific (CLAUDE.md rule 2). A company's workspaces, boards and
// limits come from `lane_config.monday`. Facts below come from Monday's developer documentation as summarised by the lead on Dec 7, 2026 (`.agent/notes/T-378-vendor-facts.md`); see the PR notes for
// what was and was not confirmed against the live pages.

export const MONDAY_PROVIDER = "monday" as const;

/** The only host a Monday token may be sent to. */
export const MONDAY_HOST = "api.monday.com";
export const MONDAY_API_BASE = `https://${MONDAY_HOST}`;
/** The one request path (a GraphQL endpoint: every operation is a POST of a fixed query text). */
export const MONDAY_API_PATH = "/v2";
/**
 * One pinned `API-Version`, never `current`. `2026-10` was the Current version on Dec 7, 2026 (maintenance from Jan 15, 2027, when `2027-01` becomes current: the pin is then moved on purpose,
 * with the queries re-checked). The other application pins `2025-04`, which is past maintenance.
 */
export const MONDAY_API_VERSION = "2026-10";

/** What the connect form accepts: 20 to 4,096 printable ASCII characters without spaces (spec 6.4). */
export const MONDAY_TOKEN_PATTERN = /^[\x21-\x7e]{20,4096}$/;

// ---- request shaping (spec 7.3)
/** Boards per `boards` query. */
export const MONDAY_BOARDS_PER_QUERY = 5;
/** Items per page. */
export const MONDAY_ITEMS_PAGE = 100;
/** Most pages followed for one board (a board of 5,000 items is far past what a task view is for; the rest is cut, with a fixed warning). */
export const MONDAY_MAX_ITEM_PAGES = 50;
/** `boards(ids)` and `items(ids)` accept at most 100 ids. */
export const MONDAY_IDS_PER_QUERY = 100;
export const MONDAY_FOLDERS_PAGE = 100;
export const MONDAY_DISCOVER_BOARDS_PAGE = 500;
export const MONDAY_USERS_PAGE = 500;
/** Most pages of one paged scan (folders, boards, users): a runaway answer never loops. */
export const MONDAY_MAX_SCAN_PAGES = 20;
/** The newest comments of an item (spec 6.2). */
export const MONDAY_UPDATES_LIMIT = 30;

/** Per attempt. A page read waits at most this long for Monday. */
export const MONDAY_TIMEOUT_MS = 20_000;
/** Largest answer accepted (a 100-item page with subitems is far below this). */
export const MONDAY_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** The shortest wait ever advised after a rate, complexity, concurrency or daily limit (spec 6.5). */
export const MONDAY_MIN_RETRY_SECONDS = 60;
/** The longest wait advised (a day). */
export const MONDAY_MAX_RETRY_SECONDS = 86_400;

export const MONDAY_DEFAULT_COLOR = "#c4c4c4";

/** Column types the portal may edit later (T-381, spec 9.1). Listed here so the read side marks them; nothing in this task writes. */
/** The column types the write tasks (T-381, T-382) may edit; read by `toMondayValue` there. */
export const MONDAY_EDITABLE_TYPES: ReadonlySet<string> = new Set(["text", "long_text", "status", "people", "date", "timeline", "link", "numbers", "checkbox", "email", "phone"]);

// ---- fixed texts. Monday's own error message text is never shown, stored or logged (it can quote content): codes and statuses only.
export const MONDAY_MESSAGES = {
  reconnect_required: "Monday needs a new token",
  rate_limited: "Monday is limiting requests",
  daily_limit: "Monday's daily limit for this account is reached",
  transient: "Monday did not answer",
  forbidden: "The Monday user of this connection cannot see this board",
  not_found: "Monday does not know this board",
  provider_error: "Monday could not complete the request",
  complexity: "Monday refused a request that was too large",
} as const;

/** The code Monday sends when the account's daily allowance is used up. */
export const MONDAY_DAILY_LIMIT_CODE = "DAILY_LIMIT_EXCEEDED";
