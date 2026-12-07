// The body of `POST /api/lanes/<CODE>/tasks/portal` (T-380; docs/specs/tasks-monday.md 8, 10): the three writes of the Tasks page into the portal's OWN tables (project ranks, task priorities, completed
// projects). A plain module on purpose: no server imports, so the route (lib/tasks-api.ts) and the browser's request builder (lib/tasks-client.ts, types only) share one definition.
// Ids are Monday ids (`^[1-9][0-9]{0,19}$`, no leading zero), a dashboard id is the settings' own (`^[a-z0-9-]{1,40}$`). Nothing here is Monday text.
import { z } from "zod";

export const PORTAL_ID = /^[1-9][0-9]{0,19}$/;
export const PORTAL_DASHBOARD = /^[a-z0-9-]{1,40}$/;
/** At most this many ranked projects (the database refuses more as well). */
export const MAX_RANKED = 50;
/** A request body larger than this is refused unread (50 ids make about 1.2 KB). */
export const MAX_PORTAL_BODY_BYTES = 4096;
export const TASK_PRIORITY_WORDS = ["Critical", "High", "Medium", "Low"] as const;

const id = z.string().regex(PORTAL_ID);
const dashboard = z.string().regex(PORTAL_DASHBOARD);

/** One of the three writes. `strictObject`: a key that is not listed is a refusal, never ignored. */
export const portalBodySchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("set_ranks"), dashboard, order: z.array(id).max(MAX_RANKED) }),
  z.strictObject({ action: z.literal("set_task_priority"), dashboard, boardId: id, itemId: id, priority: z.enum(TASK_PRIORITY_WORDS).nullable() }),
  z.strictObject({ action: z.literal("set_project_completed"), dashboard, boardId: id, completed: z.boolean() }),
]);
export type PortalWrite = z.infer<typeof portalBodySchema>;

/** The fixed answers of the route (the page maps each to one fixed line; none carries Monday text or an id). */
export type PortalError = "forbidden" | "not_found" | "not_owner" | "bad_request" | "too_large" | "unsupported" | "rate_limited" | "unavailable" | "not_saved";
