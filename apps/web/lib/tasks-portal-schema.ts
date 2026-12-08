// The body of `POST /api/lanes/<CODE>/tasks/portal` (T-380; docs/specs/tasks-monday.md 8, 10): the three writes of the Tasks page into the portal's OWN tables (project ranks, task priorities, completed
// projects). A plain module on purpose: no server imports, so the route (lib/tasks-api.ts) and the browser's request builder (lib/tasks-client.ts, types only) share one definition.
// Ids are Monday ids (`^[1-9][0-9]{0,19}$`, no leading zero), a dashboard id is the settings' own (`^[a-z0-9-]{1,40}$`). Nothing here is Monday text.
import { z } from "zod";
import { MAX_KNOWN, MAX_RANKED, TASK_PRIORITY_WORDS } from "./tasks-portal-limits";

export const PORTAL_ID = /^[1-9][0-9]{0,19}$/;
export const PORTAL_DASHBOARD = /^[a-z0-9-]{1,40}$/;
export { MAX_KNOWN, MAX_RANKED, TASK_PRIORITY_WORDS, type TaskPriorityWord } from "./tasks-portal-limits";
/** A request body larger than this is refused unread (50 ids make about 1.2 KB). */
export const MAX_PORTAL_BODY_BYTES = 4096;

const id = z.string().regex(PORTAL_ID);
const dashboard = z.string().regex(PORTAL_DASHBOARD);

/** One of the three writes. `strictObject`: a key that is not listed is a refusal, never ignored. */
export const portalBodySchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("set_ranks"), dashboard, order: z.array(id).max(MAX_RANKED), known: z.array(id).max(MAX_KNOWN) }),
  z.strictObject({ action: z.literal("set_task_priority"), dashboard, boardId: id, itemId: id, priority: z.enum(TASK_PRIORITY_WORDS).nullable() }),
  z.strictObject({ action: z.literal("set_project_completed"), dashboard, boardId: id, completed: z.boolean() }),
]);
export type PortalWrite = z.infer<typeof portalBodySchema>;

/** The fixed answers of the route (the page maps each to one fixed line; none carries Monday text or an id). */
export type PortalError = "forbidden" | "not_found" | "not_owner" | "bad_request" | "too_large" | "unsupported" | "rate_limited" | "unavailable" | "not_connected" | "reconnect_required" | "mfa_required" | "not_saved";
