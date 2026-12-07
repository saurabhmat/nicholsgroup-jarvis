"use client";
// One board as Monday shows it: groups with their items and subitems (T-379; ported from the source's BoardView; Monday is read-only here: no "+ Add item", no "+ Add subitem", no inline rename, the edit task adds them. T-380 adds the type of the portal writes that the page offers, `PortalActions`).
// Names, titles and cells are Monday text, drawn as text. The group accent comes through `groupColor` (a #rrggbb value or one of the source's colour names, else the default blue).
import { ChevronDown, ChevronRight, Maximize2, Search } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { cn } from "@nichols/ui";
import type { TaskPriorityWord } from "@/lib/tasks-portal-limits";
import { groupColor, isSubtasks, type MondayColumn, type MondayItem, type TasksBoard } from "@/lib/tasks-view-model";
import CellEditor, { InlineText } from "./cell-editor";

const colWidth = (col: MondayColumn): string =>
  col.type === "long_text" ? "min-w-[240px] max-w-[240px]" : col.type === "people" ? "min-w-[150px] max-w-[150px]" : col.type === "timeline" ? "min-w-[190px] max-w-[190px]" : "min-w-[140px] max-w-[140px]";

/** The writes into the portal's own tables (T-380). Every one names the company whose route it goes to (rule 1). A company the person may not change answers false: its controls are not drawn. */
export type PortalActions = {
  /** A company's ranking now: its board ids in rank order. */
  ranking: (laneId: string) => string[];
  canRank: (laneId: string) => boolean;
  canPrioritise: (laneId: string) => boolean;
  canComplete: (laneId: string) => boolean;
  /** The boards of a company that the page holds now (the ones Monday returned): the ranking editor takes this list when it loads an order. */
  held: (laneId: string) => string[];
  /** `known` = the boards the page held when the order was made; left out, it is the boards the page holds now (an order made in the same click). */
  setRanks: (laneId: string, order: string[], known?: string[]) => void;
  setTaskPriority: (board: TasksBoard, item: MondayItem, priority: TaskPriorityWord | null) => void;
  setCompleted: (laneId: string, boardId: string, completed: boolean) => void;
};

export type ViewActions = {
  /** Opens the item drawer. */
  openItem: (item: MondayItem, board: TasksBoard) => void;
  /** Absent = read-only (no control is drawn). */
  portal?: PortalActions;
};

export default function BoardView({ board, actions }: { board: TasksBoard; actions: ViewActions }) {
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const columns = board.columns.filter((c) => !isSubtasks(c));
  const hasSubitems = board.columns.some(isSubtasks);
  const subColumns = board.subitemColumns;

  const q = search.trim().toLowerCase();
  const byGroup = useMemo(() => {
    const matches = (i: MondayItem): boolean => !q || i.name.toLowerCase().includes(q) || Object.values(i.values).some((v) => v.text?.toLowerCase().includes(q)) || i.subitems.some(matches);
    const m = new Map<string, MondayItem[]>();
    for (const g of board.groups) m.set(g.id, []);
    for (const i of board.items) if (matches(i)) m.get(i.groupId)?.push(i);
    return m;
  }, [board, q]);

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative max-w-sm flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search this board…"
            aria-label="Search this board"
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
          />
        </div>
        <span className="text-sm text-slate-500">
          {board.items.length} items · {board.groups.length} groups
        </span>
      </div>

      {board.groups.map((group) => {
        const items = byGroup.get(group.id) ?? [];
        if (q && items.length === 0) return null;
        const isCollapsed = collapsed.has(group.id);
        const color = groupColor(group.color);

        return (
          <div key={group.id} className="overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
            <button onClick={() => toggle(collapsed, setCollapsed, group.id)} aria-expanded={!isCollapsed} className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-slate-50">
              {isCollapsed ? <ChevronRight className="h-4 w-4" style={{ color }} /> : <ChevronDown className="h-4 w-4" style={{ color }} />}
              <span className="font-semibold" style={{ color }}>
                {group.title}
              </span>
              <span className="text-xs text-slate-400">
                {items.length} item{items.length === 1 ? "" : "s"}
              </span>
            </button>

            {!isCollapsed && (
              <div className="overflow-x-auto">
                <table className="w-max min-w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-y border-slate-300 bg-slate-100 text-xs text-slate-600">
                      <th className="sticky left-0 z-10 min-w-[320px] max-w-[320px] bg-slate-100 px-3 py-2 text-left font-medium" style={{ boxShadow: `inset 4px 0 0 ${color}` }}>
                        Item
                      </th>
                      {columns.map((c) => (
                        <th key={c.id} className={cn("border-l border-slate-200 px-2 py-2 text-left font-medium", colWidth(c))}>
                          {c.title}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const isOpen = expanded.has(item.id);
                      return (
                        <Fragment key={item.id}>
                          <tr className="group border-b border-slate-200 hover:bg-slate-50/60">
                            <td className="sticky left-0 z-10 min-w-[320px] max-w-[320px] bg-white px-2 py-1 group-hover:bg-slate-50" style={{ boxShadow: `inset 4px 0 0 ${color}` }}>
                              <div className="flex items-center gap-1 pl-1">
                                {hasSubitems ? (
                                  <button onClick={() => toggle(expanded, setExpanded, item.id)} className="flex-shrink-0 p-0.5 text-slate-400 hover:text-slate-700" title="Subitems" aria-expanded={isOpen} aria-label={`Subitems of ${item.name}`}>
                                    {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                  </button>
                                ) : (
                                  <span className="w-4" />
                                )}
                                <div className="min-w-0 flex-1">
                                  <InlineText value={item.name} />
                                </div>
                                {item.subitems.length > 0 && <span className="flex-shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">{item.subitems.length}</span>}
                                <button onClick={() => actions.openItem(item, board)} className="flex-shrink-0 p-1 text-slate-300 opacity-0 hover:text-blue-600 focus-visible:opacity-100 group-hover:opacity-100" title="Open item" aria-label={`Open ${item.name}`}>
                                  <Maximize2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                            {columns.map((c) => (
                              <td key={c.id} className={cn("border-l border-slate-200 px-1 py-1", colWidth(c))}>
                                <CellEditor col={c} cell={item.values[c.id]} users={board.users} />
                              </td>
                            ))}
                          </tr>

                          {isOpen && (
                            <tr className="border-b border-slate-200 bg-slate-50/70">
                              <td colSpan={columns.length + 1} className="py-2 pl-10 pr-4">
                                <SubitemTable parent={item} columns={subColumns} board={board} />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function SubitemTable({ parent, columns, board }: { parent: MondayItem; columns: MondayColumn[]; board: TasksBoard }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="w-max min-w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
            <th className="min-w-[260px] max-w-[260px] px-3 py-1.5 text-left font-medium">Subitem</th>
            {columns.map((c) => (
              <th key={c.id} className={cn("border-l border-slate-200 px-2 py-1.5 text-left font-medium", colWidth(c))}>
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {parent.subitems.map((sub) => (
            <tr key={sub.id} className="border-b border-slate-200">
              <td className="min-w-[260px] max-w-[260px] px-2 py-1">
                <InlineText value={sub.name} />
              </td>
              {columns.map((c) => (
                <td key={c.id} className={cn("border-l border-slate-200 px-1 py-1", colWidth(c))}>
                  <CellEditor col={c} cell={sub.values[c.id]} users={board.users} />
                </td>
              ))}
            </tr>
          ))}
          {parent.subitems.length === 0 && (
            <tr>
              <td colSpan={columns.length + 1} className="px-3 py-2 text-xs text-slate-400">
                No subitems
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
