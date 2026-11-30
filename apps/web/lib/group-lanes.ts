// The companies of the "group" view (T-306, docs/specs/group-view.md 6.3). A PURE function: it reads nothing and calls nothing. The group is a way of looking at
// the companies a person can already open, never a permission: `listed` is exactly what this request's `guards().listLanes()` returned (member at AAL2, enabled,
// served by this deployment), and the setting can only narrow it.
import type { LaneSummary } from "@nichols/core/lanes";

export type GroupSetting = {
  /** The group's name (GROUP_VIEW_NAME); null = the option does not exist. */
  name: string | null;
  /** GROUP_VIEW_LANES; null = every eligible company the person can open. */
  lanes: readonly string[] | null;
};

export type Group = { name: string; members: LaneSummary[] };

/**
 * `null` when the name is unset or fewer than two companies remain. Nichols Law is kept out by its data plane (only `core`-plane lanes are members), never by a
 * company code (CLAUDE.md rule 2). A configured code the person cannot open adds nothing (the setting narrows, never widens). Order = the order of `listed`.
 */
export function groupLanes(listed: readonly LaneSummary[], setting: GroupSetting): Group | null {
  const name = setting.name?.trim();
  if (!name) return null;
  const wanted = setting.lanes ? new Set(setting.lanes) : null;
  const members = listed.filter((l) => l.dataPlane === "core" && (wanted === null || wanted.has(l.laneId)));
  return members.length >= 2 ? { name, members } : null;
}
