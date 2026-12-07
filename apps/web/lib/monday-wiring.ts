// The production dependencies of the Monday row of Settings (T-378): the guards of the request, the company's Monday settings and `me`. Server only.
import "server-only";
import type { Guards } from "@nichols/core/auth";
import { mondaySettings } from "@nichols/connectors/monday-reader";
import type { MondaySectionDeps } from "./monday-connection";
import { whoAmI } from "./monday-who";

export async function mondaySectionDeps(g: Pick<Guards, "requireRole" | "requireStepUp">): Promise<MondaySectionDeps> {
  return {
    guards: g,
    settings: async (laneId) => {
      const view = await mondaySettings(laneId);
      return view.monday === null ? null : { enabled: view.monday.enabled };
    },
    whoAmI,
  };
}
