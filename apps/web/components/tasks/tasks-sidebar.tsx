"use client";
// The inner column of the Tasks page (T-379; ported from the source's ITSidebar): dashboard switcher, "Dashboard", the ranked projects, the sections with their companies and projects (with open-task
// counts), the Completed list, and the footer line. No brand tile (the portal has its own shell). Icons come from each dashboard's `icon` setting, not from its id. In the group, a company chip shows
// on projects only when boards of two or more companies are shown. Names are Monday or settings text, drawn as text. Nothing here changes data: the ranking, task-priority and completing controls are in the main area (T-380).
import { Archive, BookOpen, Briefcase, Building2, Check, CheckCircle2, ChevronDown, ChevronRight, ChevronsUpDown, CalendarDays, Compass, FolderKanban, Landmark, LayoutDashboard, Megaphone, Monitor, Users, Wallet, type LucideIcon } from "lucide-react";
import { createElement, useState } from "react";
import { cn } from "@nichols/ui";
import { boardKey, companiesOf, formatTime, openCount, own, rankedKeys, type Member, type MergedDashboard, type MergedTasks, type TasksBoard } from "@/lib/tasks-view-model";
import { RankBadge } from "./priority-editor";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const ICONS: Record<string, LucideIcon> = { monitor: Monitor, calendar: CalendarDays, landmark: Landmark, wallet: Wallet, megaphone: Megaphone, users: Users, briefcase: Briefcase, book: BookOpen, archive: Archive, compass: Compass, dashboard: LayoutDashboard };
const iconFor = (icon: string): LucideIcon => own(ICONS, icon) ?? LayoutDashboard;

function DashboardSwitcher({ dashboards, current, onSelect }: { dashboards: MergedDashboard[]; current: MergedDashboard | null; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="mb-6 flex w-full items-center gap-2.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2.5 text-left text-sm text-white transition-colors hover:bg-slate-800/70" aria-label="Switch dashboard">
          {createElement(iconFor(current?.icon ?? "dashboard"), { className: "h-4 w-4 flex-shrink-0 text-slate-400" })}
          <span className="truncate font-medium">{current?.name ?? "Dashboards"}</span>
          <ChevronsUpDown className="ml-auto h-3.5 w-3.5 text-slate-500" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) p-1">
        {dashboards.map((d) => {
          const Icon = iconFor(d.icon);
          return (
            <button
              key={d.id}
              onClick={() => {
                onSelect(d.id);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm hover:bg-slate-100"
            >
              <Icon className="h-4 w-4 text-slate-500" />
              <span>{d.name}</span>
              {d.id === current?.id && <Check className="ml-auto h-4 w-4 text-blue-600" />}
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

function Count({ n, active }: { n: number | null | undefined; active?: boolean }) {
  return n == null ? null : <span className={cn("ml-auto flex h-5 min-w-[22px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums", active ? "bg-white/20 text-white" : "bg-slate-800 text-slate-400")}>{n}</span>;
}

/** A small chip with the company's code, shown on a project only when boards of two or more companies are on the page. */
function CompanyChip({ code }: { code: string }) {
  return <span className="flex-shrink-0 rounded bg-slate-800 px-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{code}</span>;
}

export default function TasksSidebar({
  merged,
  members,
  dashboard,
  selection,
  onSelect,
  onDashboard,
  connected,
  className,
}: {
  merged: MergedTasks;
  members: readonly Member[];
  dashboard: MergedDashboard | null;
  /** 'tasks' for the cross-board view, otherwise a board key (`<CODE>.<boardId>`). */
  selection: string;
  onSelect: (s: string) => void;
  onDashboard: (id: string) => void;
  /** At least one company has answered with boards. */
  connected: boolean;
  className?: string;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const byKey = new Map<string, TasksBoard>(merged.boards.map((b) => [boardKey(b.laneId, b.id), b]));
  const completed = merged.completed;
  const isDone = (key: string) => Boolean(completed[key]);
  const refs = dashboard ? companiesOf(dashboard).flatMap((c) => c.boards.map((p) => ({ ...p, key: boardKey(p.laneId, p.id), label: c.name }))) : [];
  const nameOf = (key: string, fallback: string) => byKey.get(key)?.project ?? fallback;
  const completedProjects = refs.filter((p) => isDone(p.key)).sort((a, b) => (completed[b.key]?.completedAt ?? "").localeCompare(completed[a.key]?.completedAt ?? ""));
  const sections = (dashboard?.sections ?? [])
    .map((s) => ({ ...s, companies: s.companies.map((c) => ({ ...c, boards: c.boards.filter((p) => !isDone(boardKey(p.laneId, p.id))) })).filter((c) => c.boards.length > 0) }))
    .filter((s) => s.companies.length > 0);
  const ranked = rankedKeys(merged.ranks, members).filter((k) => !isDone(k) && refs.some((p) => p.key === k));
  const counts = new Map(merged.boards.map((b) => [boardKey(b.laneId, b.id), openCount(b)]));
  const toggle = (name: string) =>
    setCollapsed((s) => {
      const next = new Set(s);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const date = (iso: string, withYear: boolean) => new Date(iso).toLocaleDateString("en-US", withYear ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });
  const stale = merged.lines.some((l) => l.kind === "stale");

  return (
    <aside className={cn("flex w-full flex-shrink-0 flex-col border-slate-800 bg-slate-950 text-white lg:w-72 lg:border-r", className)}>
      <nav aria-label="Dashboards" className="flex-1 overflow-y-auto px-3 py-4">
        <DashboardSwitcher dashboards={merged.dashboards} current={dashboard} onSelect={onDashboard} />

        <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">Overview</p>
        <button
          onClick={() => onSelect("tasks")}
          aria-current={selection === "tasks" ? "page" : undefined}
          className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors", selection === "tasks" ? "bg-blue-600 font-medium text-white shadow-sm" : "text-slate-300 hover:bg-slate-800/70 hover:text-white")}
        >
          <LayoutDashboard className="h-4 w-4 flex-shrink-0" />
          <span>Dashboard</span>
        </button>

        {ranked.length > 0 && (
          <>
            <p className="mb-2 mt-6 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">Priorities</p>
            <div className="space-y-0.5">
              {ranked.map((key) => {
                const project = refs.find((p) => p.key === key);
                if (!project) return null;
                const active = selection === key;
                return (
                  <button key={key} onClick={() => onSelect(key)} className={cn("flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] transition-colors", active ? "bg-blue-600 font-medium text-white shadow-sm" : "text-slate-300 hover:bg-slate-800/70 hover:text-white")}>
                    <RankBadge rank={merged.ranks[key]} code={merged.ranksMulti ? project.laneId : undefined} className="min-w-[26px]" />
                    <span className="truncate">{nameOf(key, project.name)}</span>
                    <Count n={counts.get(key)} active={active} />
                  </button>
                );
              })}
            </div>
          </>
        )}

        {sections.map((section) => (
          <div key={section.title}>
            <div className="mb-2 mt-6 flex items-center justify-between px-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">{section.title}</p>
              <p className="text-[10px] text-slate-600" title="Open tasks">
                Open
              </p>
            </div>

            <div className="space-y-1">
              {section.companies.map((company) => {
                // A company can appear in more than one section, so collapse per section
                const key = `${section.title}/${company.name}`;
                const isOpen = !collapsed.has(key);
                const hasActive = company.boards.some((p) => boardKey(p.laneId, p.id) === selection);
                const total = connected ? company.boards.reduce((n, p) => n + (counts.get(boardKey(p.laneId, p.id)) ?? 0), 0) : null;
                return (
                  <div key={key}>
                    <button onClick={() => toggle(key)} aria-expanded={isOpen} className={cn("flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-colors", hasActive ? "text-white" : "text-slate-200 hover:bg-slate-800/70")}>
                      {isOpen ? <ChevronDown className="h-3.5 w-3.5 text-slate-500" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
                      <Building2 className="h-4 w-4 flex-shrink-0 text-slate-400" />
                      <span className="truncate font-medium">{company.name}</span>
                      <Count n={total} />
                    </button>

                    {isOpen && (
                      <div className="ml-[22px] space-y-0.5 border-l border-slate-800 py-0.5 pl-3">
                        {company.boards.map((project) => {
                          const k = boardKey(project.laneId, project.id);
                          const active = selection === k;
                          return (
                            <button key={k} onClick={() => onSelect(k)} className={cn("flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] transition-colors", active ? "bg-blue-600 font-medium text-white shadow-sm" : "text-slate-400 hover:bg-slate-800/70 hover:text-white")}>
                              <FolderKanban className="h-3.5 w-3.5 flex-shrink-0" />
                              <span className="truncate">{nameOf(k, project.name)}</span>
                              {merged.multi && <CompanyChip code={project.laneId} />}
                              <Count n={connected ? counts.get(k) : null} active={active} />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}

        {completedProjects.length > 0 && (
          <div>
            <button onClick={() => toggle("__completed")} aria-expanded={!collapsed.has("__completed")} className="mb-2 mt-6 flex w-full items-center gap-1.5 px-3 text-left">
              {collapsed.has("__completed") ? <ChevronRight className="h-3 w-3 text-slate-500" /> : <ChevronDown className="h-3 w-3 text-slate-500" />}
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">Completed</p>
              <span className="ml-auto text-[10px] tabular-nums text-slate-600">{completedProjects.length}</span>
            </button>
            {!collapsed.has("__completed") && (
              <div className="space-y-0.5">
                {completedProjects.map((project) => {
                  const active = selection === project.key;
                  const at = completed[project.key]?.completedAt ?? "";
                  return (
                    <button key={project.key} onClick={() => onSelect(project.key)} title={`${project.label} · completed ${date(at, true)}`} className={cn("flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] transition-colors", active ? "bg-emerald-600 font-medium text-white shadow-sm" : "text-slate-400 hover:bg-slate-800/70 hover:text-white")}>
                      <CheckCircle2 className={cn("h-3.5 w-3.5 flex-shrink-0", active ? "text-white" : "text-emerald-500")} />
                      <span className="truncate">{nameOf(project.key, project.name)}</span>
                      <span className={cn("ml-auto flex-shrink-0 text-[11px] tabular-nums", active ? "text-white/80" : "text-slate-500")}>{date(at, false)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </nav>

      <div className="flex items-center gap-2 border-t border-slate-800/80 px-5 py-4 text-xs text-slate-500">
        <span className={cn("h-2 w-2 rounded-full", connected && !stale ? "bg-emerald-500" : stale ? "bg-amber-500" : "bg-slate-600")} />
        {!connected ? "Connecting to Monday.com…" : stale && merged.fetchedAt ? `Showing boards as of ${formatTime(merged.fetchedAt)}` : "Live from Monday.com"}
      </div>
    </aside>
  );
}
