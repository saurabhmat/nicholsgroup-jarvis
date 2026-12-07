"use client";
// The item drawer (T-379; ported from the source's ItemDrawer, READ-ONLY): the item's columns, its subitems and the comment thread. The comments come through the item's own company route
// (`/api/lanes/<CODE>/tasks/updates`, plain text: the route reads `text_body` and never Monday's HTML) and are drawn as text. No composer, no group select, no rename: the edit task adds them.
import { ExternalLink, MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchUpdates, type UpdatesResult } from "@/lib/tasks-client";
import { isSubtasks, mondayItemHref, type MondayItem, type MondayUpdate, type TasksBoard } from "@/lib/tasks-view-model";
import { SubitemTable } from "./board-view";
import CellEditor, { InlineText } from "./cell-editor";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet";

export default function ItemDrawer({ item, board, parent, onClose }: { item: MondayItem; board: TasksBoard; parent: MondayItem | null; onClose: () => void }) {
  const columns = (parent ? board.subitemColumns : board.columns).filter((c) => !isSubtasks(c));
  const hasSubitems = !parent && board.columns.some(isSubtasks);
  const itemUrl = mondayItemHref(board.url, item.id);
  const group = board.groups.find((g) => g.id === item.groupId)?.title;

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
              <InlineText value={item.name} className="text-lg font-semibold" multiline />
            </div>
          </SheetTitle>
          <div className="flex items-center gap-3 text-sm">
            {!parent && group && <span className="text-slate-500">Group: <span className="text-slate-800">{group}</span></span>}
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
              <span className="truncate pt-1.5 text-sm text-slate-500" title={c.title}>
                {c.title}
              </span>
              <div className="min-w-0 max-w-sm">
                <CellEditor col={c} cell={item.values[c.id]} users={board.users} full />
              </div>
            </div>
          ))}
        </div>

        {hasSubitems && (
          <div className="px-4 pb-4">
            <h3 className="mb-2 text-sm font-semibold text-slate-700">Subitems</h3>
            <SubitemTable parent={item} columns={board.subitemColumns} board={board} />
          </div>
        )}

        <Updates laneId={board.laneId} itemId={item.id} />
      </SheetContent>
    </Sheet>
  );
}

type Load = { key: string; result: UpdatesResult };

function Updates({ laneId, itemId }: { laneId: string; itemId: string }) {
  const key = `${laneId}.${itemId}`;
  const [loaded, setLoaded] = useState<Load | null>(null);
  // "Try again" is one more GET of the same route, by the person's click; nothing is retried by itself.
  const [attempt, setAttempt] = useState(0);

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
