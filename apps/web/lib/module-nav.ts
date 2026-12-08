// The navigation entry each module owns (T-265). Home and Settings belong to no module and are always shown. A plain table with no server import, so the browser's
// "shell while a company loads" (lib/shell-memory.ts, T-387) can name the entries a company may hide without knowing the company.
import type { LaneModule } from "@nichols/core/lane-config";
import type { NavKey } from "@nichols/ui";

export const NAV_OF: Partial<Record<LaneModule, NavKey>> = { finance: "finance", approvals: "approvals", assistant: "assistant", projects: "projects", comms: "inbox", calendar: "calendar", brain: "onboarding", messages: "messages" };

/** Every entry a company's module list can hide. */
export const MODULE_NAV_KEYS: readonly NavKey[] = Object.values(NAV_OF).filter((k): k is NavKey => k !== undefined);
