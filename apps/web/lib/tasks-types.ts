// The shapes the Tasks routes answer with (T-378; docs/specs/tasks-monday.md 6.3, 7.4, 7.5). Pure types, no imports of server code: the Tasks page (T-379) imports them. Everything in an answer is
// either a number, an id, a fixed text, a time, or Monday text that the page shows AS TEXT only (rule 9): board, group, column and user names, labels, task names and cell texts, comment text.
import type { MondayBoard, MondayUser } from "@nichols/connectors/monday-pure";

export type TasksDashboardView = {
  id: string;
  name: string;
  icon: string;
  noDueDates: boolean;
  allColumns: boolean;
  ownersOnly: boolean;
  sections: { title: string; companies: { name: string; boards: { id: string; name: string }[] }[] }[];
};

/** How the daily call budget (spec 7.5) shapes this answer. `notice` is the line the page shows (T-379 words it). */
export type TasksBudgetView = {
  /** The company's own daily budget (`lane_config.monday.daily_call_budget`). */
  budget: number;
  /** Monday calls the portal made today (UTC) for this company; `null` when the counter could not be read. */
  used: number | null;
  /** The fresh time and the page's poll interval in seconds, after the 80% rule. */
  refreshSeconds: number;
  /** The page stops polling after this many minutes without activity. */
  idlePauseMinutes: number;
  /** `reduced`: 80% used, refreshing every 300 s; `exhausted`: 100% used, no automatic reads; `daily_limit`: Monday's own limit for the account is reached. */
  notice: null | "reduced" | "exhausted" | "daily_limit";
  /** The next midnight UTC (when both the portal's count and Monday's own daily limit reset), ISO. */
  resetsAt: string;
  /** When the Refresh button may read again, or null when it may now. */
  refreshAllowedAt: string | null;
};

export type TasksStale = { since: string; kind: "rate_limited" | "daily_limit" | "transient" | "reconnect_required" | "budget"; retryAt: string | null };

export type TasksEditing = {
  allowed: boolean;
  /** Why not (spec 6.3, 9.5), the first gate that is off in the database's order: `not_owner`, `not_live`, `policy`, `drafts`, `not_connected` (T-382: computed per person on the server, lib/tasks-editing.ts). */
  reason: "not_owner" | "not_live" | "policy" | "drafts" | "not_connected" | "unavailable" | null;
  /** The authenticator step-up is inside the company's Monday window (only when `allowed`). */
  unlocked: boolean;
  /** When the window ends (ISO), or null. */
  unlockedUntil: string | null;
};

export type TasksSnapshot = {
  state: "ok";
  laneId: string;
  dashboards: TasksDashboardView[];
  dashboard: string;
  boards: MondayBoard[];
  users: MondayUser[];
  /** The Monday user of this company's connection (the comments are posted as this user; T-382), or null when it could not be read. */
  mondayUser?: string | null;
  /** board id -> rank (1 = top), for the boards of this dashboard. */
  ranks: Record<string, number>;
  /** True when no ranking was ever saved for the dashboard and `ranks` is the settings' default order. */
  ranksAreDefault: boolean;
  /** item id -> Critical | High | Medium | Low, for boards without a Priority column. */
  taskPriorities: Record<string, string>;
  /** board id -> completed time (ISO). */
  completed: Record<string, { completedAt: string }>;
  ranksSavable: boolean;
  taskPrioritiesSavable: boolean;
  completedSavable: boolean;
  editing: TasksEditing;
  /** The person may mark a project completed or reopen it (an owner of this company). */
  canComplete: boolean;
  /** The person may rank this company's projects and set task priorities on boards without a Priority column (an owner of this company; T-380). The page shows no control without it. */
  canRank: boolean;
  /** `lane_config.monday.done_labels`: the status labels that count as done (T-379: the page counts open tasks and overdue ones with them; a setting, never a constant in the page). */
  doneLabels: string[];
  /** `lane_config.monday.archive_labels`: a status label that means archived is never offered in the status picker (archiving is its own action; T-382). */
  archiveLabels?: string[];
  /** `lane_config.monday.show_on_company_page` (T-379: the company page shows its one line when false; a person who cannot read the settings learns it here). */
  showOnCompanyPage: boolean;
  /** Fixed texts (a board name from the settings may be part of one); never Monday's own message. */
  errors: string[];
  fetchedAt: string;
  stale: TasksStale | null;
  /** The answer is the one cached a moment ago because Refresh was pressed twice within 30 seconds ("Just refreshed"). */
  justRefreshed: boolean;
  budget: TasksBudgetView;
};

/** What a request that cannot show boards answers (HTTP 200, so the group page can skip it without an error). */
export type TasksNotShown =
  | { state: "not_connected" }
  | { state: "reconnect_required"; dashboards: TasksDashboardView[] }
  | {
      state: "unavailable";
      kind: "rate_limited" | "daily_limit" | "transient" | "budget";
      /** The next try may be made at this time (ISO), or null. */
      retryAt: string | null;
      dashboards: TasksDashboardView[];
      budget: TasksBudgetView;
    };

export type TasksSnapshotAnswer = TasksSnapshot | TasksNotShown;

export type TasksUpdatesAnswer = { updates: { id: string; text: string; createdAt: string; creator: { id: string; name: string } | null }[] };
