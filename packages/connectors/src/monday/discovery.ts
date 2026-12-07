// Dashboards from the settings plus discovery (T-378; spec 5.2). Pure: the reads (`./reader.ts`) give the scan and the live names; this decides which boards each dashboard holds.
//   - A configured board that Monday no longer returns is dropped without an error; a company label or a section left empty is dropped too.
//   - A board that is not configured, not hidden, of type `board`, whose TOP-LEVEL folder id is a dashboard's `folder_id`, joins that dashboard: into its only list on a one-section dashboard, else into the
//     dashboard's `new_boards_section`, grouped by the board's own (innermost) folder name. Matching is by folder ID, never by name (P-9).
//   - A board in any other folder, or at the workspace root, is not shown; a new top-level folder is not shown until a dashboard names its id (L-2).
//   - Board names follow Monday: the live name replaces the setting's fallback.
import type { MondayConfig } from "@nichols/core/lane-config";
import type { ScanResult } from "./reader";

export type DashboardBoard = { id: string; name: string };
export type DashboardCompany = { name: string; boards: DashboardBoard[] };
export type DashboardSection = { title: string; companies: DashboardCompany[] };
export type ResolvedDashboard = {
  id: string;
  name: string;
  icon: string;
  noDueDates: boolean;
  allColumns: boolean;
  ownersOnly: boolean;
  defaultRanks: string[];
  sections: DashboardSection[];
};

export type DashboardInput = MondayConfig["dashboards"][number];

/** The settings' own lists as they are before Monday is asked (also the fallback when a scan fails: spec 5.2 "the configured list is used"). */
export function configuredDashboards(settings: Pick<MondayConfig, "dashboards">): ResolvedDashboard[] {
  return settings.dashboards.map((d) => ({
    id: d.id,
    name: d.name,
    icon: d.icon,
    noDueDates: d.no_due_dates,
    allColumns: d.all_columns,
    ownersOnly: d.owners_only,
    defaultRanks: [...d.default_ranks],
    sections: d.sections.map((s) => ({ title: s.title, companies: s.companies.map((c) => ({ name: c.name, boards: c.boards.map((b) => ({ id: b.id, name: b.name })) })) })),
  }));
}

/** Every configured board id of the settings, in order. */
export const configuredBoardIds = (settings: Pick<MondayConfig, "dashboards">): string[] => settings.dashboards.flatMap((d) => d.sections.flatMap((s) => s.companies.flatMap((c) => c.boards.map((b) => b.id))));

/** The workspaces whose boards are scanned: `discovery` on and `discover: true`. */
export const scannedWorkspaces = (settings: Pick<MondayConfig, "discovery" | "workspaces">): string[] => (settings.discovery ? settings.workspaces.filter((w) => w.discover).map((w) => w.id) : []);

export function resolveDashboards(settings: Pick<MondayConfig, "dashboards" | "hidden_board_ids" | "discovery" | "workspaces">, scan: ScanResult, liveNames: ReadonlyMap<string, string>): ResolvedDashboard[] {
  const dashboards = configuredDashboards(settings);
  for (const d of dashboards) {
    for (const s of d.sections) {
      for (const c of s.companies) {
        c.boards = c.boards.filter((b) => liveNames.has(b.id)).map((b) => ({ id: b.id, name: liveNames.get(b.id) as string }));
      }
      s.companies = s.companies.filter((c) => c.boards.length > 0);
    }
    d.sections = d.sections.filter((s) => s.companies.length > 0);
  }
  if (!settings.discovery || scannedWorkspaces(settings).length === 0) return dashboards;

  const folders = new Map(scan.folders.map((f) => [f.id, f]));
  /** The folders from the top-level one down to the board's own folder. */
  const folderPath = (id: string | null): { id: string; name: string }[] => {
    const path: { id: string; name: string }[] = [];
    const seen = new Set<string>();
    for (let f = id; f !== null && folders.has(f) && !seen.has(f); f = folders.get(f)?.parent ?? null) {
      seen.add(f);
      path.unshift({ id: f, name: (folders.get(f) as { name: string }).name });
    }
    return path;
  };
  const known = new Set<string>([...configuredBoardIds(settings), ...settings.hidden_board_ids]);
  const added = scan.boards.filter((b) => b.type === "board" && !known.has(b.id)).sort((a, b) => a.name.localeCompare(b.name));
  for (const b of added) {
    const path = folderPath(b.folderId);
    const top = path[0];
    if (!top) continue;
    const i = settings.dashboards.findIndex((d) => d.folder_id === top.id);
    const dash = dashboards[i];
    const cfg = settings.dashboards[i];
    if (!dash || !cfg) continue;
    const board = { id: b.id, name: b.name };
    if (cfg.sections.length === 1) {
      // A plain list: into its only list (made again when the whole list was dropped above).
      const section = dash.sections[0] ?? (dash.sections[0] = { title: cfg.sections[0]?.title ?? dash.name, companies: [] });
      const company = section.companies[0] ?? (section.companies[0] = { name: cfg.sections[0]?.companies[0]?.name ?? dash.name, boards: [] });
      company.boards.push(board);
    } else {
      let section = dash.sections.find((s) => s.title === cfg.new_boards_section);
      if (!section) dash.sections.push((section = { title: cfg.new_boards_section, companies: [] }));
      const group = path[path.length - 1]?.name ?? top.name;
      const company = section.companies.find((c) => c.name === group);
      if (company) company.boards.push(board);
      else section.companies.push({ name: group, boards: [board] });
    }
  }
  return dashboards;
}

/** Every board id a dashboard shows. */
export const dashboardBoardIds = (d: Pick<ResolvedDashboard, "sections">): string[] => d.sections.flatMap((s) => s.companies.flatMap((c) => c.boards.map((b) => b.id)));

/** The section and company label a board sits under (a settings label, not a portal company), for the snapshot's `company`. */
export function labelOf(d: Pick<ResolvedDashboard, "sections">, boardId: string): { company: string; project: string } | null {
  for (const s of d.sections) for (const c of s.companies) for (const b of c.boards) if (b.id === boardId) return { company: c.name, project: b.name };
  return null;
}
