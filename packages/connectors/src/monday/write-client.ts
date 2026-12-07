// The Monday WRITE client (T-381; rule 5): the only code that sends a mutation to Monday, and it is BUILT only by the approvals-only writer wiring (`./writer-entry.ts`; `createMondayWriteClient` is a
// restricted name: lint, and write-boundary.test.ts, prove it). The read table (`./queries.ts`) holds no mutation and this table holds no query: the two can never be confused.
//
// The mutations below are the closed table: fixed texts, written from the reference pages read on Dec 7, 2026 (`.agent/notes/T-378-vendor-facts.md` section F), with VARIABLES only; no text is ever built
// from data. `create_labels_if_missing` is the literal `false` in every text that accepts it (no default is documented; a label is never created, spec 9.6). Only `{ id }` is selected (and the subitem's
// board for a subitem). `archive_item` is not here (the source archives by a status label). No request is retried (`retry: false`, no transport retry): a repeat after a timeout could write twice.
// Same freshness rules as the reader: the guard runs first (a refused call reads no token and sends no request), the token comes from the Vault for this one call and is never kept, every request is
// counted through `meter`, and every failure leaves as a ConnectorError with a fixed message (Monday's own text is never used).
import type { LaneId } from "@nichols/core";
import { z } from "zod";
import { ConnectorError } from "../contract/errors";
import type { MondayAnswer, MondayApiDeps } from "./api";
import { createMondayApi } from "./api";

export const MONDAY_MUTATIONS = {
  /** The item NAME is the key `name` of the same JSON (vendor facts F). `values` is a JSON string. */
  changeValues: `mutation ($board: ID!, $item: ID!, $values: JSON!) { change_multiple_column_values(board_id: $board, item_id: $item, column_values: $values, create_labels_if_missing: false) { id } }`,
  moveToGroup: `mutation ($item: ID!, $group: String!) { move_item_to_group(item_id: $item, group_id: $group) { id } }`,
  changeSimple: `mutation ($board: ID!, $item: ID!, $column: String!, $value: String) { change_simple_column_value(board_id: $board, item_id: $item, column_id: $column, value: $value, create_labels_if_missing: false) { id } }`,
  createItem: `mutation ($board: ID!, $group: String!, $name: String!) { create_item(board_id: $board, group_id: $group, item_name: $name, create_labels_if_missing: false) { id } }`,
  createSubitem: `mutation ($parent: ID!, $name: String!) { create_subitem(parent_item_id: $parent, item_name: $name, create_labels_if_missing: false) { id board { id } } }`,
  createUpdate: `mutation ($item: ID!, $body: String!) { create_update(item_id: $item, body: $body) { id } }`,
} as const;
export type MondayMutation = keyof typeof MONDAY_MUTATIONS;

/** The field of `data` each mutation answers in. */
export const MUTATION_FIELD: Record<MondayMutation, string> = {
  changeValues: "change_multiple_column_values",
  moveToGroup: "move_item_to_group",
  changeSimple: "change_simple_column_value",
  createItem: "create_item",
  createSubitem: "create_subitem",
  createUpdate: "create_update",
};

const id = z.string().regex(/^[1-9][0-9]{0,19}$/);
const group = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const column = z.string().regex(/^[a-z0-9_]{1,100}$/);
const name = z.string().min(1).max(1100);
const VARIABLES: Record<MondayMutation, z.ZodType<Record<string, unknown>>> = {
  changeValues: z.strictObject({ board: id, item: id, values: z.string().min(2).max(40_000) }),
  moveToGroup: z.strictObject({ item: id, group }),
  changeSimple: z.strictObject({ board: id, item: id, column, value: z.string().max(1000) }),
  createItem: z.strictObject({ board: id, group, name }),
  createSubitem: z.strictObject({ parent: id, name }),
  createUpdate: z.strictObject({ item: id, body: z.string().min(1).max(60_000) }),
};

export type MondayWriteOptions = { meter?: () => void; signal?: AbortSignal };

export interface MondayWriteClient {
  /** Sends ONE mutation of the table. A name outside the table, or variables of the wrong shape, are refused with `invalid_input` before the guard and any token read. Never retried. */
  mutate(laneId: LaneId, conn: unknown, op: MondayMutation, variables: Record<string, unknown>, opts?: MondayWriteOptions): Promise<MondayAnswer>;
}

export type MondayWriteClientDeps = Omit<MondayApiDeps<MondayMutation>, "table">;

export function createMondayWriteClient(deps: MondayWriteClientDeps): MondayWriteClient {
  const api = createMondayApi<MondayMutation>({ ...deps, table: MONDAY_MUTATIONS });
  return {
    async mutate(laneId, conn, op, variables, opts = {}) {
      if (typeof op !== "string" || !Object.hasOwn(MONDAY_MUTATIONS, op)) throw new ConnectorError({ kind: "invalid_input", message: "This Monday write is not allowed" });
      if (!VARIABLES[op].safeParse(variables).success) throw new ConnectorError({ kind: "invalid_input", message: "The Monday write is not valid" });
      // `scoped`: a refusal of this one board or item (a 200 answer with a permission error) does not end the connection; a 401 or 403 status still does (spec 9.4).
      return api.query(laneId, conn, op, variables, { scoped: true, ...(opts.meter ? { meter: opts.meter } : {}), ...(opts.signal ? { signal: opts.signal } : {}) });
    },
  };
}

/** The id Monday returned for a mutation (a digit string), or null when the answer does not carry one. */
export function createdId(op: MondayMutation, answer: MondayAnswer): string | null {
  const v = (answer.data as Record<string, unknown>)[MUTATION_FIELD[op]];
  const idv = typeof v === "object" && v !== null ? (v as { id?: unknown }).id : undefined;
  const s = typeof idv === "number" ? String(idv) : idv;
  return typeof s === "string" && /^[1-9][0-9]{0,19}$/.test(s) ? s : null;
}
