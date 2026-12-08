// The body of `POST /api/lanes/<CODE>/tasks/edit` (T-382; docs/specs/tasks-monday.md 9.3, 10): what the editors of the Tasks page send. A plain module on purpose (no server imports; only zod and the plain
// intent module of the approvals package): the route (lib/tasks-api.ts) and the browser's request builder (lib/tasks-client.ts) share ONE definition.
// The browser sends INTENTS (what the person chose and what they saw), never a Monday value, a column type or a query: the server reads the board and builds the exact change (`runMondayEdit`).
// A body is ONE intent of any kind, or - for an archive of several tasks - up to 10 archive intents of ONE board, each with its own client request id. Unknown keys are refused, never ignored: a body that
// carries a `userId`, an `email` or a `laneId` is a refusal (the person and the company come from the session and the URL only).
import { mondayIntentSchema, type MondayEditIntent } from "@nichols/approvals/monday-intent";
import { z } from "zod";

/** At most 50 tasks per click (spec 9.6), sent in requests of at most ARCHIVE_CHUNK (10): one request never outlives the function's time limit, and the limiter counts one token per action. */
export const MAX_ARCHIVE_PER_CLICK = 50;
export const ARCHIVE_CHUNK = 10;
/** A body over this is refused unread: a comment is at most 10,000 characters (40 KB as UTF-8), a cell at most 10,000. */
export const MAX_EDIT_BODY_BYTES = 131_072;

export const editBodySchema = z
  .strictObject({ intents: z.array(mondayIntentSchema).min(1).max(ARCHIVE_CHUNK) })
  .refine((b) => new Set(b.intents.map((i) => i.clientRequestId)).size === b.intents.length, "request ids")
  .refine((b) => b.intents.length === 1 || b.intents.every((i) => i.kind === "archive"), "several only for archive")
  .refine((b) => b.intents.length === 1 || new Set(b.intents.map((i) => i.boardId)).size === 1, "one board")
  .refine((b) => b.intents.length === 1 || new Set(b.intents.map((i) => (i.kind === "archive" ? i.itemId : ""))).size === b.intents.length, "one task once");
export type EditBody = z.infer<typeof editBodySchema>;

/** One action's answer: the fixed status and reason codes of `@nichols/approvals/monday-intent` and the action's id (null when nothing was proposed). */
export type EditAnswer = { results: { status: "saved" | "not_saved" | "changed_in_monday" | "unknown"; actionId: string | null; reason: string | null }[] };
export type { MondayEditIntent };
