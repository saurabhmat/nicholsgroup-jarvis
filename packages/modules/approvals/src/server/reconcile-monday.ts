// The Monday handler of action.reconcile_stuck (T-381; docs/specs/tasks-monday.md 9.4). Read-only (rule 4/5): it holds `findWrite`, `verifyWrite` and `settleWrite` only (the writer's reconciler read side has
// no `executeWrite`), so it can never write. An edit left `executing` (the request timed out and the look-up found nothing, the accepted change could not be read back yet, or the process died) is
// finished by the SAME comparisons the writer uses.
//   claim says "sent" with the id           -> read it back by id: verified; different content = failed verification_mismatch; not readable yet = undecided (sent, not read back).
//   update / move / archive, no id recorded -> `settleWrite`: the change is there = verified `already_applied` (the id is the item's); still as before = undecided; something else = failed verification_mismatch.
//   create / comment, no id recorded       -> look up the connection's Monday user's entry since the claim: one match = verified `already_applied`; several = failed `ambiguous_match`; none = undecided.
//   undecided                              -> looked at again next sweep; at reconcile_give_up_minutes the sweep ends it failed / `outcome_unknown` ("Not sure it reached Monday: check the board before doing
//                                             it again"). NOT FOUND NEVER MEANS "NOT SENT": the sweep never sends again.
// The action's content is still held while it is `executing`, which is what the comparisons use; it is purged with the terminal transition.
import { isConnectorError } from "@nichols/connectors";
import { mondaySubjectItem, parseMondayAction } from "@nichols/connectors/monday-write-pure";
import { mondayFailureCodeOf, mondayLookupWindow, type MondayReconciler } from "@nichols/connectors/write";
import type { LaneId } from "@nichols/core";
import { MONDAY_ACTION_OF_INTENT } from "../monday-intent";
import { mondayActionOf, type MondayConn } from "./monday";
import type { ActionReconciler, ReconcileDecision } from "./reconcile";
import type { MondayActionRow } from "./rows";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MONDAY_ACTION_TYPES_LIST: readonly string[] = Object.values(MONDAY_ACTION_OF_INTENT);

export type MondayReconcilerDeps = {
  reconciler: Pick<MondayReconciler, "findWrite" | "verifyWrite" | "settleWrite">;
  loadWriteConnection(laneId: LaneId, connectionId: string): Promise<MondayConn>;
};

const isMismatch = (e: unknown): boolean => mondayFailureCodeOf(e) === "verification_mismatch";

/** A connector failure as an undecided code (looked at again until the give-up time). Codes only, never a message. */
function undecidedOf(e: unknown): { kind: "undecided"; code: string } {
  if (isConnectorError(e)) {
    if (e.info.kind === "reconnect_required" || e.info.kind === "connection_unavailable") return { kind: "undecided", code: "reconcile_connection_unhealthy" };
    if (e.info.kind === "forbidden") return { kind: "undecided", code: "reconcile_scope_missing" };
    if (e.info.kind === "not_found") return { kind: "undecided", code: "reconcile_item_gone" };
    if (e.info.kind === "rate_limited") return { kind: "undecided", code: "reconcile_rate_limited" };
  }
  return { kind: "undecided", code: "reconcile_lookup_failed" };
}

export function createMondayActionReconciler(deps: MondayReconcilerDeps): ActionReconciler {
  return {
    actionTypes: MONDAY_ACTION_TYPES_LIST,
    async decide({ laneId, row: anyRow, claimOutcome, claimExternalId }): Promise<ReconcileDecision> {
      const row = anyRow as unknown as MondayActionRow;
      if (typeof row.approvedBy !== "string" || !UUID.test(row.approvedBy) || row.proposerUserId !== row.approvedBy) return { kind: "failed", code: "reconcile_payload_changed", outcome: "outcome_unknown" };
      const parsed = parseMondayAction(row.actionType, row.target, row.payload);
      if (parsed === null) return { kind: "failed", code: "reconcile_payload_changed", outcome: "outcome_unknown" };
      const action = mondayActionOf(laneId, row, row.approvedBy);
      const window = mondayLookupWindow(row.executingAt);
      let conn: MondayConn;
      try {
        conn = await deps.loadWriteConnection(laneId, row.connectionId);
      } catch (e) {
        const u = isConnectorError(e) && e.info.kind === "not_found" ? { kind: "undecided" as const, code: "reconcile_connection_missing" } : undecidedOf(e);
        return claimOutcome === "sent" && claimExternalId !== null ? { ...u, sentUnverified: true } : u;
      }

      // 1. The claim says the change was accepted and holds its id: read it back directly.
      if (claimOutcome === "sent" && claimExternalId !== null) {
        try {
          await deps.reconciler.verifyWrite(laneId, conn, action, claimExternalId);
          return { kind: "verified", externalId: claimExternalId, outcome: "accepted" };
        } catch (e) {
          if (isMismatch(e)) return { kind: "failed", code: "verification_mismatch", outcome: "mismatch" };
          return { ...undecidedOf(e), sentUnverified: true };
        }
      }

      // 2. No id was recorded.
      const itemId = mondaySubjectItem(parsed);
      if (parsed.type === "monday.item.update" || parsed.type === "monday.item.move" || parsed.type === "monday.item.archive") {
        if (itemId === null) return { kind: "failed", code: "reconcile_payload_changed", outcome: "outcome_unknown" };
        try {
          const settled = await deps.reconciler.settleWrite(laneId, conn, action);
          if (settled === "applied") return { kind: "verified", externalId: itemId, outcome: "already_applied" };
          if (settled === "different") return { kind: "failed", code: "verification_mismatch", outcome: "mismatch" };
          return { kind: "undecided", code: "outcome_unknown" };
        } catch (e) {
          return undecidedOf(e);
        }
      }
      let ids: string[];
      try {
        ids = await deps.reconciler.findWrite(laneId, conn, action, window);
      } catch (e) {
        return undecidedOf(e);
      }
      if (ids.length === 0) return { kind: "undecided", code: "outcome_unknown" };
      if (ids.length > 1) return { kind: "failed", code: "ambiguous_match", outcome: "outcome_unknown" };
      try {
        await deps.reconciler.verifyWrite(laneId, conn, action, ids[0] as string, window);
        return { kind: "verified", externalId: ids[0] as string, outcome: "already_applied" };
      } catch (e) {
        if (isMismatch(e)) return { kind: "failed", code: "verification_mismatch", outcome: "mismatch" };
        return undecidedOf(e);
      }
    },
  };
}
