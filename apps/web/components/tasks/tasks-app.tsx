"use client";
// The Tasks page (T-379; ported from the source's ITDashboardApp): the inner dark column and the main area, one feed of the member companies' own snapshot routes. On `/group/projects` the members are
// the group's companies; on `/<CODE>/projects` it is that one company. The address is kept with `history.replaceState`: `?dashboard=<id>&board=<CODE>.<boardId>` in the group, `?dashboard=<id>&board=<boardId>`
// on a company page; a company code that is not a member, a dashboard that is not an id and a board that is not digits are ignored (parseAddress). Only ids are kept in the address; nothing from Monday is
// stored in the browser (rule 6). Below 1024 px the inner column is a "Dashboards" disclosure above the main area; tables scroll sideways.
import Link from "next/link";
import { ChevronDown, LayoutDashboard } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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
  /** Company page only: the group's name when the person has the group view (the link of the "shown on the group page" line, spec 5.1), else null. */
  groupLink?: string | null;
};

export function TasksApp({ members, groupName, groupLink = null }: TasksAppProps) {
  const grouped = groupName !== null;
  const rootName = groupName ?? members[0]?.name ?? "Tasks";
  const [ready, setReady] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [selection, setSelection] = useState("tasks");
  const [navOpen, setNavOpen] = useState(false);

  // The address is read once, after the page has loaded in the browser (the server renders the same empty page for every address).
  useEffect(() => {
    const a = parseAddress(window.location.search, members, grouped);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address exists only in the browser, after mount
    setAsked(a.dashboard);
    setSelection(a.board ? boardKey(a.board.laneId, a.board.boardId) : "tasks");
    setReady(true);
  }, [members, grouped]);

  const feed = useTasksFeed(ready ? members : [], asked);
  // The merge depends on the answers only (not on the clock), so the boards keep their identity between the 30-second ticks and the row memos hold.
  const merged = useMemo(() => mergeTasks(members, feed.results, feed.chosen ?? asked), [members, feed.results, feed.chosen, asked]);
  const dashboard = merged.dashboards.find((d) => d.id === merged.dashboardId) ?? null;
  // The switcher keeps the last known list while a new dashboard loads and when every read failed (settings data, not Monday text).
  const dashboardList = merged.dashboards.length > 0 ? merged.dashboards : feed.dashboards;
  const currentId = merged.dashboardId ?? feed.chosen ?? asked;
  const switcherCurrent = dashboardList.find((d) => d.id === currentId) ?? null;
  const board = merged.boards.find((b) => boardKey(b.laneId, b.id) === selection);
  const shownSelection = board ? selection : "tasks";
  const mainRef = useRef<HTMLElement>(null);

  // Keep ?dashboard= and ?board= in the address bar so a view can be bookmarked. While the data is still loading the board asked for stays in the address; once it is shown not to exist, it goes.
  // A dashboard that no company has (the not-found fallback) is replaced by the one actually shown.
  useEffect(() => {
    if (!ready) return;
    const [wantLane, wantId] = selection.split(".");
    const wanted = !board && feed.loading && selection !== "tasks" && wantLane !== undefined && wantId !== undefined && members.some((m) => m.code === wantLane) ? { laneId: wantLane, boardId: wantId } : null;
    const shown = board ? { laneId: board.laneId, boardId: board.id } : wanted;
    const dashboardParam = asked !== null && (feed.loading || merged.dashboardId === asked) ? asked : null;
    const query = formatAddress({ dashboard: dashboardParam, board: shown }, grouped);
    const path = window.location.pathname + query;
    if (window.location.pathname + window.location.search !== path) window.history.replaceState(null, "", path);
  }, [ready, asked, board, grouped, feed.loading, merged.dashboardId, selection, members]);

  // A new page or a new dashboard starts at the top of the main area (lost in the port, found in review).
  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [shownSelection, merged.dashboardId]);

  // Company page of a company whose boards are shown on the group page (`show_on_company_page: false`): one line (spec 5.1). The server page knows this for a person who can read the settings; for anyone
  // else the company's own route says it in its answer.
  const first = members[0] ? feed.results[members[0].code] : undefined;
  if (!grouped && first?.status === "ok" && !first.answer.showOnCompanyPage) return <ShownElsewhere company={rootName} groupName={groupLink} />;

  const switchDashboard = (id: string) => {
    setSelection("tasks");
    setNavOpen(false);
    if (id !== currentId) setAsked(id);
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
        merged={{ ...merged, dashboards: dashboardList }}
        members={members}
        dashboard={switcherCurrent}
        selection={shownSelection}
        onSelect={select}
        onDashboard={switchDashboard}
        connected={merged.boards.length > 0}
        className={cn("max-h-[70dvh] min-h-0 lg:max-h-none", navOpen ? "flex" : "hidden", "lg:flex")}
      />
      <main ref={mainRef} className="min-w-0 flex-1 overflow-auto px-4 py-5 lg:px-8 lg:py-7">
        {/* Remount per dashboard so one dashboard's filters never apply to another */}
        <TasksMain key={merged.dashboardId ?? "none"} merged={merged} members={members} dashboard={dashboard} rootName={rootName} groupName={groupName} selection={shownSelection} onSelect={select} feed={feed} />
      </main>
    </div>
  );
}

/** The one line of spec 5.1, with the link to the group page when the person has the group. */
export function ShownElsewhere({ company, groupName }: { company: string; groupName: string | null }) {
  return (
    <div className="rounded-xl border border-slate-300 bg-white p-6 text-sm text-slate-700">
      {groupName !== null ? (
        <p>
          The Monday boards of {company} are shown on the{" "}
          <Link href="/group/projects" className="font-medium text-blue-600 hover:underline">
            {groupName}
          </Link>{" "}
          page.
        </p>
      ) : (
        <p>The Monday boards of {company} are shown on another page.</p>
      )}
    </div>
  );
}
