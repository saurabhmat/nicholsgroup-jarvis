"use client";
// The item drawer (T-379; ported from the source's ItemDrawer): the item's columns, its subitems and the comment thread. The comments come through the item's own company route
// (`/api/lanes/<CODE>/tasks/updates`, plain text: the route reads `text_body` and never Monday's HTML) and are drawn as text. T-382: where `actions.edit` says the person may change this board's company
// (allowed AND unlocked) the name, the group (a group of this board only; not for a subitem), the cells and the subitems are editable and the comment composer is drawn; otherwise it is the read-only drawer.
// The composer says what it will do ("Posts this exact text to Monday as <Monday user> with your name (logged)."): Ctrl/Cmd+Enter posts on a desktop, the button only on a phone; the text is kept when the
// post fails and cleared only when Monday has it. The comment is the person's own typing: it goes into the request and nowhere else (rule 6).
import { ExternalLink, Loader2, Lock, MessageSquare, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchUpdates, type UpdatesResult } from "@/lib/tasks-client";
import { commentProblem, isEditableColumn, LOCKED_COLUMN_TITLE } from "@/lib/tasks-edit";
import { isSubtasks, mondayItemHref, type MondayItem, type MondayUpdate, type TasksBoard } from "@/lib/tasks-view-model";
import { cellSaver, nameSaver, SubitemTable, type ViewActions } from "./board-view";
import CellEditor, { InlineText } from "./cell-editor";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet";

/** What a drawer without actions can do: nothing (read-only). */
const READ_ONLY: ViewActions = { openItem: () => undefined };

export default function ItemDrawer({ item, board, parent, actions = READ_ONLY, onClose }: { item: MondayItem; board: TasksBoard; parent: MondayItem | null; actions?: ViewActions; onClose: () => void }) {
  const columns = (parent ? board.subitemColumns : board.columns).filter((c) => !isSubtasks(c));
  const hasSubitems = !parent && board.columns.some(isSubtasks);
  const itemUrl = mondayItemHref(board.url, item.id);
  const group = board.groups.find((g) => g.id === item.groupId)?.title;
  const edit = actions.edit?.can(board.laneId) ? actions.edit : undefined;

  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-2xl">
        <SheetHeader className="border-b border-slate-200 pr-12">
          <SheetDescription className="text-xs">
            {board.company} · {board.project}
            {parent && <> · subitem of “{parent.name}”</>}
          </SheetDescription>
          <SheetTitle asChild>
            <div className="text-lg">
              <InlineText value={item.name} onSave={nameSaver(actions, board, item)} label="Rename" className="text-lg font-semibold" />
            </div>
          </SheetTitle>
          <div className="flex items-center gap-3 text-sm">
            {!parent && edit && (
              <label className="flex items-center gap-2 text-slate-500">
                Group
                <select value={item.groupId} onChange={(e) => edit.move(board, item, e.target.value)} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-sm text-slate-800">
                  {board.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!parent && !edit && group && <span className="text-slate-500">Group: <span className="text-slate-800">{group}</span></span>}
            {itemUrl !== null && (
              <a href={itemUrl} target="_blank" rel="noopener noreferrer" className="ml-auto flex items-center gap-1 text-blue-600 hover:underline">
                Open in Monday <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </SheetHeader>

        <div className="space-y-1 p-4">
          {columns.map((c) => (
            <div key={c.id} className="grid grid-cols-[160px_1fr] items-start gap-2 py-1">
              <span className="flex items-center gap-1 truncate pt-1.5 text-sm text-slate-500" title={c.title}>
                {c.title}
                {edit && !isEditableColumn(c) && <Lock className="h-3 w-3 flex-shrink-0 text-slate-400" aria-label={LOCKED_COLUMN_TITLE} role="img"><title>{LOCKED_COLUMN_TITLE}</title></Lock>}
              </span>
              <div className="min-w-0 max-w-sm">
                <CellEditor col={c} cell={item.values[c.id]} users={board.users} full onSave={cellSaver(actions, board, item, c)} archiveLabels={board.archiveLabels} />
              </div>
            </div>
          ))}
        </div>

        {hasSubitems && (
          <div className="px-4 pb-4">
            <h3 className="mb-2 text-sm font-semibold text-slate-700">Subitems</h3>
            <SubitemTable parent={item} columns={board.subitemColumns} board={board} actions={actions} />
          </div>
        )}

        <Updates laneId={board.laneId} itemId={item.id} compose={edit ? { post: (text) => edit.comment(board, item, text), user: edit.mondayUser(board.laneId) } : null} />
      </SheetContent>
    </Sheet>
  );
}

type Load = { key: string; result: UpdatesResult };

const COMMENT_PROBLEM = { empty: "", too_long: "A comment can have at most 10,000 characters.", refused: "This comment has a character that Monday cannot take." } as const;

function Updates({ laneId, itemId, compose }: { laneId: string; itemId: string; compose: { post: (text: string) => Promise<"saved" | "failed">; user: string | null } | null }) {
  const key = `${laneId}.${itemId}`;
  const [loaded, setLoaded] = useState<Load | null>(null);
  // "Try again" is one more GET of the same route, by the person's click; nothing is retried by itself.
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState("");
  const [posting, setPosting] = useState(false);
  const problem = draft === "" ? null : commentProblem(draft);
  const canPost = compose !== null && !posting && draft.trim() !== "" && problem === null;
  const post = async () => {
    if (!compose || !canPost) return;
    setPosting(true);
    try {
      const sent = draft;
      const r = await compose.post(sent);
      // The box is emptied only when Monday has the comment and it still holds exactly what was sent; the thread is read again.
      if (r === "saved") {
        setDraft((d) => (d === sent ? "" : d));
        setLoaded(null);
        setAttempt((n) => n + 1);
      }
    } finally {
      setPosting(false);
    }
  };

  useEffect(() => {
    const ac = new AbortController();
    void fetchUpdates(laneId, itemId, ac.signal).then((result) => {
      if (!ac.signal.aborted) setLoaded({ key, result });
    });
    return () => ac.abort();
  }, [laneId, itemId, key, attempt]);

  // A result of another item (the drawer moved on) is never shown.
  const result = loaded?.key === key ? loaded.result : null;
  const updates: MondayUpdate[] | null = result?.status === "ok" ? result.updates : result?.status === "none" ? [] : null;

  return (
    <div className="border-t border-slate-200 px-4 pb-6 pt-4">
      <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-700">
        <MessageSquare className="h-4 w-4" /> Updates
      </h3>
      {compose && (
        <div className="mb-3 space-y-1">
          <div className="flex gap-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return;
                // desktop only: on a phone only the button posts (an accidental key must never be an approval)
                if (typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 1024px)").matches) return;
                e.preventDefault();
                void post();
              }}
              rows={2}
              placeholder="Write an update… (posts to Monday)"
              aria-label="Write an update"
              className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            />
            <button type="button" onClick={() => void post()} disabled={!canPost} className="self-end rounded-lg bg-blue-600 p-2 text-white disabled:opacity-40" title="Post update" aria-label="Post update">
              {posting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </div>
          <p className="text-xs text-slate-500">Posts this exact text to Monday as {compose.user ?? "the Monday user of this connection"} with your name (logged).</p>
          {problem !== null && problem !== "empty" && <p className="text-xs text-red-600">{COMMENT_PROBLEM[problem]}</p>}
        </div>
      )}
      {result === null && <p className="text-sm text-slate-400">Loading…</p>}
      {result?.status === "unavailable" && (
        <p className="mb-2 text-sm text-slate-500">
          The comments could not be loaded. Try again in a minute.{" "}
          <button
            type="button"
            onClick={() => {
              setLoaded(null);
              setAttempt((n) => n + 1);
            }}
            className="font-medium text-blue-600 hover:underline"
          >
            Try again
          </button>
        </p>
      )}
      {updates?.length === 0 && <p className="text-sm text-slate-400">No updates yet</p>}
      <div className="space-y-2">
        {updates?.map((u) => (
          <div key={u.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
            <div className="mb-1 flex justify-between text-xs text-slate-500">
              <span className="font-medium text-slate-700">{u.creator?.name ?? "Unknown"}</span>
              <span>{u.createdAt ? new Date(u.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm text-slate-700">{u.text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
