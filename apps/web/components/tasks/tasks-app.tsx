"use client";
// The Tasks page (T-379; ported from the source's ITDashboardApp): the inner dark column and the main area, one feed of the member companies' own snapshot routes. On `/group/projects` the members are
// the group's companies; on `/<CODE>/projects` it is that one company. The address is kept with `history.replaceState`: `?dashboard=<id>&board=<CODE>.<boardId>` in the group, `?dashboard=<id>&board=<boardId>`
// on a company page; a company code that is not a member, a dashboard that is not an id and a board that is not digits are ignored (parseAddress). Only ids are kept in the address; nothing from Monday is
// stored in the browser (rule 6). Below 1024 px the inner column is a "Dashboards" disclosure above the main area; tables scroll sideways.
import { ChevronDown, LayoutDashboard } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@nichols/ui";
import { boardKey, formatAddress, mergeTasks, parseAddress, type Member } from "@/lib/tasks-view-model";
import TasksMain from "./tasks-main";
import TasksSidebar from "./tasks-sidebar";
import { useTasksFeed } from "./use-tasks-feed";

export type TasksAppProps = {
  /** The member companies that may show Monday boards (group) or the one company (company page), in order. Code and name come from the server's access check. */
  members: Member[];
  /** The group's name on the group page, else null. */
  groupName: string | null;
};

export default function TasksApp({ members, groupName }: TasksAppProps) {
  const grouped = groupName !== null;
  const rootName = groupName ?? members[0]?.name ?? "Tasks";
  const [ready, setReady] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [selection, setSelection] = useState("tasks");
  const [navOpen, setNavOpen] = useState(false);

  // The address is read once, after the page has loaded in the browser (the server renders the same empty page for every address).
  useEffect(() => {
    const a = parseAddress(window.location.search, members, grouped);
    setAsked(a.dashboard);
    setSelection(a.board ? boardKey(a.board.laneId, a.board.boardId) : "tasks");
    setReady(true);
  }, [members, grouped]);

  const feed = useTasksFeed(ready ? members : [], asked);
  const merged = useMemo(() => mergeTasks(members, feed.results, feed.chosen ?? asked, feed.now), [members, feed.results, feed.chosen, asked, feed.now]);
  const dashboard = merged.dashboards.find((d) => d.id === merged.dashboardId) ?? null;
  const board = merged.boards.find((b) => boardKey(b.laneId, b.id) === selection);
  const shownSelection = board ? selection : "tasks";

  // Keep ?dashboard= and ?board= in the address bar so a view can be bookmarked.
  useEffect(() => {
    if (!ready) return;
    const state = { dashboard: asked, board: board ? { laneId: board.laneId, boardId: board.id } : null };
    const query = formatAddress(state, null, grouped);
    const path = window.location.pathname + query;
    if (window.location.pathname + window.location.search !== path) window.history.replaceState(null, "", path);
  }, [ready, asked, board, grouped]);

  const switchDashboard = (id: string) => {
    setSelection("tasks");
    setNavOpen(false);
    if (id !== merged.dashboardId) setAsked(id);
  };
  const select = (key: string) => {
    setSelection(key);
    setNavOpen(false);
  };

  return (
    <div data-slot="tasks-app" className="flex flex-col overflow-hidden rounded-xl border border-slate-300 bg-slate-50 text-slate-900 lg:h-[calc(100dvh-4rem)] lg:flex-row">
      <button type="button" onClick={() => setNavOpen((o) => !o)} aria-expanded={navOpen} className="flex items-center gap-2 bg-slate-950 px-4 py-3 text-left text-sm font-medium text-white lg:hidden">
        <LayoutDashboard className="h-4 w-4 text-slate-400" /> Dashboards
        <ChevronDown className={cn("ml-auto h-4 w-4 text-slate-400 transition-transform", navOpen && "rotate-180")} />
      </button>
      <TasksSidebar
        merged={merged}
        members={members}
        dashboard={dashboard}
        selection={shownSelection}
        onSelect={select}
        onDashboard={switchDashboard}
        connected={merged.boards.length > 0}
        className={cn("max-h-[70dvh] min-h-0 lg:max-h-none", navOpen ? "flex" : "hidden", "lg:flex")}
      />
      <main className="min-w-0 flex-1 overflow-auto px-4 py-5 lg:px-8 lg:py-7">
        {/* Remount per dashboard so one dashboard's filters never apply to another */}
        <TasksMain key={merged.dashboardId ?? "none"} merged={merged} members={members} dashboard={dashboard} rootName={rootName} groupName={groupName} selection={shownSelection} onSelect={select} feed={feed} />
      </main>
    </div>
  );
}
