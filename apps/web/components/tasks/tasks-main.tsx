"use client";
// The main area of the Tasks page (T-379; ported from the source's ITDashboard): the heading with breadcrumb, the sync line, "Open in Monday", Refresh, the amber notices, then either the cross-board
// view or one board, and the item drawer. The data comes from the page's feed (use-tasks-feed.ts), already merged by lib/tasks-view-model.ts: one company on a company page, the members on the group
// page. Monday can be changed here only where the company's own answer says this person may (T-382: every gate open and the authenticator step-up inside the window: `canEditMonday`); an edit is sent as an
// INTENT to that board's own company route and shown at once; a company where editing is off gets one "View only" line, and "Unlock editing" runs the existing authenticator step-up and comes back to
// this address. The portal's own data (project ranks, task priorities on boards without a Priority column, completed projects) can be changed by an owner of
// the board's company (T-380): each change is shown at once, goes to that company's own route, and is put back with one fixed line if it is refused; a person who may not change a company's boards gets no
// control for them (the server's answer says so, per company). Monday text is drawn as text; "Open in Monday" only on a `<slug>.monday.com` address.
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, ExternalLink, Loader2, LockKeyhole, RefreshCw, RotateCcw, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { cn } from "@nichols/ui";
import { mondayReasonText, normalizeMondayText } from "@nichols/approvals/monday-intent";
import { archiveIntent, cellEditItem, commentIntent, commentProblem, createItemIntent, createSubitemIntent, inputAcceptable, moveEditItem, newRequestId, overlayOf, renameEditItem, sendTextHash, unlockHref, type EditItem } from "@/lib/tasks-edit";
import { ARCHIVE_CHUNK, MAX_ARCHIVE_PER_CLICK } from "@/lib/tasks-edit-schema";
import { boardKey, canEditMonday, companiesOf, isPlaceholder, dashboardTitle, formatTime, lineText, mondayBoardHref, NOT_CONNECTED_TEXT, PAUSED_TEXT, rankedKeys, taskPrefix, unlockedUntilText, viewOnlyText, type Member, type MondayItem, type MergedDashboard, type MergedTasks, type TasksBoard } from "@/lib/tasks-view-model";
import BoardView, { type EditActions, type ViewActions } from "./board-view";
import type { PortalWrite } from "@/lib/tasks-portal-schema";
import { MAX_KNOWN } from "@/lib/tasks-portal-limits";
import type { TaskPriorityWord } from "@/lib/tasks-portal-limits";
import ItemDrawer from "./item-drawer";
import { RankBadge, RankMenu } from "./priority-editor";
import TasksView from "./tasks-view";

export type FeedView = {
  loading: boolean;
  refreshing: boolean;
  paused: boolean;
  justRefreshed: boolean;
  refresh: () => void;
  now: number;
  refreshAllowedAt: number | null;
  /** Writes into the portal's own tables (T-380); absent = nothing can be changed (read-only tests). */
  write?: (code: string, write: PortalWrite) => void;
  saving?: boolean;
  saveError?: string | null;
  dismissSaveError?: () => void;
  /** T-382: Monday edits to one company's own route; absent = nothing can be changed (read-only tests). */
  edit?: (code: string, items: readonly EditItem[]) => Promise<readonly { keep: boolean; text: string | null }[]>;
  /** A Monday edit has not been answered yet ("Saving to Monday…"). */
  savingMonday?: boolean;
  /** One fixed line for a refusal made in the page itself (a value the server would refuse, a browser that cannot make a request id). */
  notice?: (text: string) => void;
  /** Companies whose unconfirmed saved changes were dropped after 10 minutes. */
  lastKnown?: ReadonlySet<string>;
};

const timeAgo = (iso: string, now: number): string => {
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  return s < 60 ? "just now" : `${String(Math.round(s / 60))} min ago`;
};

/** An item and where it sits (a subitem has its parent). */
function findItem(boards: readonly TasksBoard[], key: { boardKey: string; itemId: string }): { item: MondayItem; board: TasksBoard; parent: MondayItem | null } | null {
  const board = boards.find((b) => boardKey(b.laneId, b.id) === key.boardKey);
  if (!board) return null;
  for (const item of [...board.items, ...board.archivedItems]) {
    if (item.id === key.itemId) return { item, board, parent: null };
    const sub = item.subitems.find((s) => s.id === key.itemId);
    if (sub) return { item: sub, board, parent: item };
  }
  return null;
}

export default function TasksMain({
  merged,
  members,
  dashboard,
  rootName,
  groupName,
  selection,
  onSelect,
  feed,
}: {
  merged: MergedTasks;
  members: readonly Member[];
  dashboard: MergedDashboard | null;
  /** The group's or the company's name, first in the breadcrumb. */
  rootName: string;
  /** The group's name when this is the group page (for the "no boards" line), else null. */
  groupName: string | null;
  selection: string;
  onSelect: (s: string) => void;
  feed: FeedView;
}) {
  const [opened, setOpened] = useState<{ boardKey: string; itemId: string } | null>(null);
  const write = feed.write;
  const can = merged.can;
  const dashboardId = merged.dashboardId;
  // The boards of a company that this page held (the same answer the order is made from): the route refuses a save that would leave out a board with a saved rank that the page did not hold.
  const knownOf = useCallback((laneId: string) => [...new Set(merged.boards.filter((b) => b.laneId === laneId).map((b) => b.id))].slice(0, MAX_KNOWN), [merged.boards]);
  const ranked = useMemo(() => rankedKeys(merged.ranks, members), [merged.ranks, members]);
  const actions: ViewActions = useMemo(
    () => ({
      openItem: (item, board) => {
        if (!isPlaceholder(item.id)) setOpened({ boardKey: boardKey(board.laneId, board.id), itemId: item.id });
      },
      // Every change names its company and goes to that company's own route (rule 1); the dashboard is the one shown.
      ...(write && dashboardId
        ? {
            portal: {
              ranking: (laneId: string) => ranked.filter((k) => k.startsWith(`${laneId}.`)).map((k) => k.slice(laneId.length + 1)),
              canRank: (laneId: string) => can[laneId]?.rank === true,
              canPrioritise: (laneId: string) => can[laneId]?.priority === true,
              canComplete: (laneId: string) => can[laneId]?.complete === true,
              held: knownOf,
              setRanks: (laneId: string, order: string[], known?: string[]) =>
                write(laneId, { action: "set_ranks", dashboard: dashboardId, order, known: (known ?? knownOf(laneId)).slice(0, MAX_KNOWN) }),
              setTaskPriority: (board: TasksBoard, item: MondayItem, priority: TaskPriorityWord | null) =>
                write(board.laneId, { action: "set_task_priority", dashboard: dashboardId, boardId: board.id, itemId: item.id, priority }),
              setCompleted: (laneId: string, boardId: string, completed: boolean) => write(laneId, { action: "set_project_completed", dashboard: dashboardId, boardId, completed }),
            },
          }
        : {}),
    }),
    [write, can, dashboardId, ranked, knownOf],
  );
  // ---- the Monday editors (T-382): the server's word per company, then one intent per change to that company's own route
  const feedEdit = feed.edit;
  /** The request id of each comment draft (S3): kept ONLY while the outcome is unknown and the text (its hash; the text itself is never kept) is unchanged. Saved or refused: the slot is gone, the next Post is a new request. */
  const [commentIds] = useState(() => new Map<string, { hash: string; id: string }>());
  const notice = feed.notice;
  const editing = merged.editing;
  const editActions: EditActions | undefined = useMemo(() => {
    if (!feedEdit) return undefined;
    const say = (text: string) => notice?.(text);
    /** Sends one request to the board's company and says whether the change is on its way to Monday (saved, or not sure: the page keeps it and tells the person to check). */
    const send = async (laneId: string, items: EditItem[]): Promise<"saved" | "failed"> => {
      const ends = await feedEdit(laneId, items);
      const e = ends[0];
      return e !== undefined && e.keep ? "saved" : "failed";
    };
    return {
      can: (laneId) => canEditMonday(editing[laneId]),
      mondayUser: (laneId) => merged.mondayUsers[laneId] ?? null,
      cell: (board, item, col, input) => {
        if (!inputAcceptable(col, input)) return say(`Couldn't save to Monday: ${mondayReasonText("value")}`);
        const it = cellEditItem({ board, item }, col, input, board.users);
        if (it === null) return say(`Couldn't save to Monday: ${mondayReasonText("value")}`);
        void feedEdit(board.laneId, [it]);
      },
      rename: (board, item, name) => {
        // Never only the hidden task number: the typed title must not be empty.
        if (name.slice(taskPrefix(item.name).length).trim() === "") return say(`Couldn't save to Monday: ${mondayReasonText("invalid")}`);
        const it = renameEditItem({ board, item }, name);
        if (it === null) return say(`Couldn't save to Monday: ${mondayReasonText("invalid")}`);
        void feedEdit(board.laneId, [it]);
      },
      move: (board, item, groupId) => {
        if (groupId === item.groupId || !board.groups.some((g) => g.id === groupId)) return; // only a group of this board
        const it = moveEditItem({ board, item }, groupId);
        if (it === null) return say(`Couldn't save to Monday: ${mondayReasonText("group")}`);
        void feedEdit(board.laneId, [it]);
      },
      archive: (rows) => {
        // At most 50 per click; each board's tasks go to that board's company in requests of ten (one action per task).
        const byBoard = new Map<string, { board: TasksBoard; items: MondayItem[] }>();
        for (const r of rows.slice(0, MAX_ARCHIVE_PER_CLICK)) {
          const k = boardKey(r.board.laneId, r.board.id);
          const g = byBoard.get(k) ?? { board: r.board, items: [] };
          g.items.push(r.item);
          byBoard.set(k, g);
        }
        for (const { board, items } of byBoard.values()) {
          const list: EditItem[] = [];
          for (const item of items) {
            const id = newRequestId();
            if (id === null) return say(mondayReasonText("unavailable"));
            const intent = archiveIntent({ board, item }, id);
            if (intent !== null) list.push({ intent, overlay: overlayOf(intent, null, board.users) });
          }
          for (let i = 0; i < list.length; i += ARCHIVE_CHUNK) void feedEdit(board.laneId, list.slice(i, i + ARCHIVE_CHUNK));
        }
      },
      createItem: async (board, groupId, name) => {
        const id = newRequestId();
        if (id === null) return say(mondayReasonText("unavailable")), false;
        const intent = createItemIntent(board.id, groupId, name, id);
        if (intent === null) return say(`Couldn't save to Monday: ${mondayReasonText("invalid")}`), false;
        return (await send(board.laneId, [{ intent, overlay: overlayOf(intent, null, board.users) }])) === "saved";
      },
      createSubitem: async (board, parent, name) => {
        const id = newRequestId();
        if (id === null) return say(mondayReasonText("unavailable")), false;
        const intent = createSubitemIntent(board.id, parent.id, name, id);
        if (intent === null) return say(`Couldn't save to Monday: ${mondayReasonText("invalid")}`), false;
        return (await send(board.laneId, [{ intent, overlay: overlayOf(intent, null, board.users) }])) === "saved";
      },
      comment: async (board, item, text) => {
        if (commentProblem(text) !== null) return "failed";
        // The request id stays with the draft: Post again after "not sure" with the SAME text sends the same id (the database answers the existing action, never a second comment); a changed text is a new edit.
        const canon = normalizeMondayText(text);
        const slot = `${board.laneId}|${board.id}|${item.id}`;
        const hash = await sendTextHash(canon);
        if (hash === null) return say(mondayReasonText("unavailable")), "failed";
        const kept = commentIds.get(slot);
        const id = kept !== undefined && kept.hash === hash ? kept.id : newRequestId();
        if (id === null) return say(mondayReasonText("unavailable")), "failed";
        commentIds.set(slot, { hash, id });
        const intent = commentIntent({ board, item }, text, hash, id);
        if (intent === null) {
          commentIds.delete(slot);
          return say(`Couldn't save to Monday: ${mondayReasonText("invalid")}`), "failed";
        }
        const ends = await feedEdit(board.laneId, [{ intent, overlay: null }]);
        // Only a comment that reached Monday clears the box; when the outcome is not known the text stays, the request id stays with the draft (the database answers the existing action) and the page says to check the board.
        const done = ends[0] !== undefined && ends[0].keep && ends[0].text === null;
        const unknown = ends[0] === undefined || (ends[0].keep && ends[0].text !== null); // no answer of its own (the same request is still out) counts as unknown
        if (!unknown) commentIds.delete(slot); // saved, or definitely refused or failed: a new Post is a new request
        return done ? "saved" : "failed";
      },
    };
  }, [feedEdit, notice, editing, merged.mondayUsers, commentIds]);
  const viewActions: ViewActions = useMemo(() => (editActions ? { ...actions, edit: editActions } : actions), [actions, editActions]);
  const board = merged.boards.find((b) => boardKey(b.laneId, b.id) === selection);
  const found = opened ? findItem(merged.boards, opened) : null;
  const dashName = dashboard ? dashboardTitle(dashboard) : "Tasks";
  const withName = members.length > 1;
  const boardsHref = board ? mondayBoardHref(board.url) : null;
  // A company at a limit named the time Refresh may ask again: the button waits for it (the 30-second clock re-enables it).
  const waitUntil = feed.refreshAllowedAt !== null && feed.refreshAllowedAt > feed.now ? feed.refreshAllowedAt : null;
  const waitText = waitUntil !== null ? `Next refresh at ${formatTime(new Date(waitUntil).toISOString())}` : null;
  // The companies whose boards are in view (one board's company, or every company shown on the dashboard): what the person may do to Monday in each, as that company's own answer says
  const viewCodes = board ? [board.laneId] : merged.shown.map((m) => m.code);
  const nameOf = (code: string) => members.find((m) => m.code === code)?.name ?? code;
  const viewOnly = [...new Set(viewCodes.flatMap((c) => (feedEdit ? [viewOnlyText(editing[c], nameOf(c))] : [])).filter((t): t is string => t !== null))];
  const needsUnlock = feedEdit !== undefined && viewCodes.some((c) => editing[c]?.allowed === true && editing[c]?.unlocked !== true);
  const unlockPath = typeof window === "undefined" ? "/" : window.location.pathname;
  const unlockSearch = typeof window === "undefined" ? "" : window.location.search;
  const unlockLink = needsUnlock ? unlockHref(unlockPath, unlockSearch) : null;
  const unlocked = feedEdit !== undefined && !needsUnlock ? viewCodes.map((c) => unlockedUntilText(editing[c])).find((t): t is string => t !== null) ?? null : null;
  const completedAt = board ? merged.completed[boardKey(board.laneId, board.id)]?.completedAt : undefined;

  const lines = merged.lines.length > 0 && (
    <div role="status" className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
      <div>
        {merged.lines.map((l) => (
          <p key={`${l.laneId}${l.text}`}>{lineText(l, members, withName, feed.now)}</p>
        ))}
      </div>
    </div>
  );

  if (feed.loading && merged.empty && merged.lines.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading Monday boards…
      </div>
    );
  }

  if (merged.boards.length === 0) {
    // Nothing to show: every company is skipped (not connected), refused, or did not answer.
    const problem = merged.lines.length > 0;
    return (
      <div className="space-y-4">
        {problem ? (
          <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-6 text-red-700">
            <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0" />
            <div>
              <p className="font-semibold">Monday did not answer. Try again in a minute.</p>
              {merged.lines.map((l) => (
                <p key={`${l.laneId}${l.text}`} className="mt-1 text-sm">
                  {lineText(l, members, withName, feed.now)}
                </p>
              ))}
              <button onClick={feed.refresh} disabled={feed.loading || feed.refreshing || waitUntil !== null} title={waitText ?? undefined} className="mt-3 text-sm font-medium underline disabled:cursor-not-allowed disabled:opacity-50">
                Try again
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-300 bg-white p-6 text-sm text-slate-600">{groupName !== null ? NOT_CONNECTED_TEXT(groupName) : `Monday is not connected for ${rootName} yet.`}</div>
        )}
      </div>
    );
  }

  const key = board ? boardKey(board.laneId, board.id) : null;
  const rank = key ? merged.ranks[key] : undefined;
  const visibleBoards = merged.boards.filter((b) => !merged.completed[boardKey(b.laneId, b.id)]);
  const visibleCompanies = dashboard
    ? companiesOf(dashboard)
        .map((c) => ({ ...c, boards: c.boards.filter((p) => !merged.completed[boardKey(p.laneId, p.id)]) }))
        .filter((c) => c.boards.length > 0)
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-1">
        <div className="min-w-0">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
            <span>{rootName}</span>
            <ChevronRight className="h-3 w-3" />
            <span>{dashName}</span>
            {board && (
              <>
                <ChevronRight className="h-3 w-3" />
                <span>{board.company}</span>
              </>
            )}
          </nav>
          <h1 className="mt-1 flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-slate-900">
            {board ? board.project : dashName}
            {board && actions.portal?.canRank(board.laneId) && !completedAt ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <RankMenu boardId={board.id} name={board.project} order={actions.portal.ranking(board.laneId)} onSave={(order) => actions.portal?.setRanks(board.laneId, order)} code={merged.ranksMulti ? board.laneId : undefined} size="md" />
                {rank ? "priority project" : ""}
              </span>
            ) : board && rank ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <RankBadge rank={rank} code={merged.ranksMulti ? board.laneId : undefined} className="h-6 px-2 text-xs" />
                priority project
              </span>
            ) : null}
          </h1>
          <p className="mt-1 text-sm text-slate-500">{board ? `Monday board “${board.name}”` : "Every task across all companies and projects, live from Monday.com"}</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden items-center gap-1.5 text-xs text-slate-500 md:flex">
            {feed.paused ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                {PAUSED_TEXT}
              </>
            ) : (
              <>
                <span className={cn("h-1.5 w-1.5 rounded-full", feed.refreshing || feed.saving ? "animate-pulse bg-amber-500" : "bg-emerald-500")} />
                {feed.savingMonday ? "Saving to Monday…" : feed.saving ? "Saving…" : feed.justRefreshed ? "Just refreshed" : merged.fetchedAt ? `Synced ${timeAgo(merged.fetchedAt, feed.now)}` : "Syncing…"}
              </>
            )}
          </span>
          {unlockLink !== null && (
            <a href={unlockLink} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 shadow-sm hover:bg-blue-100">
              <LockKeyhole className="h-3.5 w-3.5" /> Unlock editing
            </a>
          )}
          {unlocked !== null && <span className="hidden text-xs text-slate-500 md:inline">{unlocked}</span>}
          {boardsHref !== null && (
            <a href={boardsHref} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50">
              Open in Monday <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          {waitText !== null && <span className="text-xs text-slate-500">{waitText}</span>}
          <button onClick={feed.refresh} disabled={feed.loading || feed.refreshing || waitUntil !== null} title={waitText ?? undefined} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50">
            <RefreshCw className={cn("h-4 w-4", (feed.loading || feed.refreshing || feed.saving) && "animate-spin")} />
            Refresh
          </button>
        </div>
      </div>

      {feed.paused && (
        <p role="status" className="text-xs text-slate-500 md:hidden">
          {PAUSED_TEXT}
        </p>
      )}

      {lines}

      {viewOnly.length > 0 && (
        <p data-testid="view-only" className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm text-slate-600">
          {viewOnly.map((t) => (
            <span key={t} className="block">
              {t}
            </span>
          ))}
        </p>
      )}

      {feed.lastKnown !== undefined && feed.lastKnown.size > 0 && (
        <p data-testid="last-known" className="text-xs text-slate-500">
          Showing Monday&apos;s last known values.
        </p>
      )}

      {feed.saveError && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle className="h-4 w-4 flex-shrink-0" />
          <span className="flex-1">{feed.saveError}</span>
          <button onClick={feed.dismissSaveError} aria-label="Dismiss">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {board && completedAt && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-emerald-600" />
          <span className="flex-1">
            <strong>Completed</strong> on {new Date(completedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · it&apos;s in the Completed section, not on the main dashboard.
          </span>
          {actions.portal?.canComplete(board.laneId) && (
            <button
              onClick={() => actions.portal?.setCompleted(board.laneId, board.id, false)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 text-sm font-medium text-emerald-800 hover:bg-emerald-100"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reopen
            </button>
          )}
        </div>
      )}

      {board ? (
        <BoardView key={`${board.laneId}.${board.id}`} board={board} actions={viewActions} />
      ) : (
        <TasksView
          // Completed projects live in the inner column's Completed section, not on the dashboard
          boards={visibleBoards}
          companies={visibleCompanies}
          members={members}
          ranks={merged.ranks}
          ranksMulti={merged.ranksMulti}
          taskPriorities={merged.taskPriorities}
          actions={viewActions}
          onOpenBoard={onSelect}
          allColumns={Boolean(dashboard?.allColumns)}
          now={feed.now}
        />
      )}

      {found && <ItemDrawer key={`${found.board.laneId}.${found.item.id}`} item={found.item} board={found.board} parent={found.parent} actions={viewActions} onClose={() => setOpened(null)} />}
    </div>
  );
}
