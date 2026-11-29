// The group view's setting for this request (T-306): GROUP_VIEW_NAME and GROUP_VIEW_LANES through the server env module. Never throws. A malformed value is
// never used (the option is off); one log line per variable per process names the VARIABLE only, never its value (spec 15 item 9, 13.5).
import { getGroupViewSetting } from "@nichols/core/env/server";
import type { GroupSetting } from "./group-lanes";

const reported = new Set<string>();

export function readGroupSetting(): GroupSetting {
  const s = getGroupViewSetting();
  for (const variable of s.invalid) {
    if (reported.has(variable)) continue;
    reported.add(variable);
    console.warn(`[group] setting ignored (not valid): ${variable}`);
  }
  return { name: s.name, lanes: s.lanes };
}
