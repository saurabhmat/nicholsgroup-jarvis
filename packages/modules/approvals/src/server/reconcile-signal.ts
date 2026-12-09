// The Signal handler of action.reconcile_stuck (T-397; docs/specs/signal.md 10.4). It holds the writer's reconciler read side (`lookup`: the relay's send record by action id, `/v1/sent/lookup`) and nothing
// else, so it can NEVER send: there is no `executeWrite` here and the relay's `/v1/send` is not reachable from this file. A send left `executing` (the request timed out, the relay answered 409 busy, the
// process died after the relay accepted it) is finished by the relay's own record:
//   record says sent (every recipient)  -> `act_claim_sent` with the record's timestamp (unless the claim already holds it), `signal_record_sent` (the message, BEFORE the terminal state: the text is purged
//                                          with it), then verified / already_applied.
//   record says sent to some only        -> the same recording, then failed / `partial` (the text reached the conversation).
//   record says sent, nobody got it      -> failed with the writer's code (`recipient_failed`, `rate_limited`, `not_delivered`): nothing reached anyone.
//   no record at all (`none`)            -> failed / `not_sent` ("safe to send again"): the relay writes its record BEFORE it calls Signal, so no record means no call was ever made. The sweep only looks at an
//                                          action after `reconcile_after_minutes`, so a send still in flight is not mistaken for one that never started.
//   unknown, or the relay cannot be reached -> undecided: looked at again next sweep; at `reconcile_give_up_minutes` the action ends failed / `outcome_unknown` ("check Signal on your phone before sending
//                                          again"). NEVER a send.
// The action's text is still held while it is `executing`, which is what the recording needs; it is purged with the terminal transition.
import { isConnectorError } from "@nichols/connectors";
import { parseSignalSend } from "@nichols/connectors/signal-write-pure";
import type { SignalReconciler } from "@nichols/connectors/write";
import type { LaneId } from "@nichols/core";
import type { ActionReconciler, ReconcileDecision } from "./reconcile";
import type { SignalActionRow } from "./rows";
import { signalActionOf, type SignalConn } from "./signal";
import type { Rpc } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SignalReconcilerDeps = {
  reconciler: Pick<SignalReconciler, "lookup">;
  loadWriteConnection(laneId: LaneId, connectionId: string): Promise<SignalConn>;
  /** The lane's service-role rpc: the recording steps (`act_claim_sent`, `signal_record_sent`) of a send the relay says went out. */
  jobRpc(laneId: LaneId): Promise<Rpc>;
};

/** A connector failure as an undecided code (the action is looked at again until the give-up time). Codes only, never a message. */
function undecidedOf(e: unknown): { kind: "undecided"; code: string } {
  if (isConnectorError(e)) {
    if (e.info.kind === "reconnect_required" || e.info.kind === "connection_unavailable") return { kind: "undecided", code: "reconcile_connection_unhealthy" };
    if (e.info.kind === "forbidden") return { kind: "undecided", code: "reconcile_feature_off" };
    if (e.info.kind === "not_found") return { kind: "undecided", code: "reconcile_not_found" };
    if (e.info.kind === "rate_limited") return { kind: "undecided", code: "reconcile_rate_limited" };
  }
  return { kind: "undecided", code: "reconcile_lookup_failed" };
}

export function createSignalActionReconciler(deps: SignalReconcilerDeps): ActionReconciler {
  return {
    actionTypes: ["signal.message.send"],
    async decide({ laneId, row: anyRow, claimOutcome, claimExternalId }): Promise<ReconcileDecision> {
      const row = anyRow as unknown as SignalActionRow;
      if (typeof row.approvedBy !== "string" || !UUID.test(row.approvedBy) || row.proposerUserId !== row.approvedBy) return { kind: "failed", code: "reconcile_payload_changed", outcome: "outcome_unknown" };
      if (parseSignalSend(row.actionType, row.target, row.payload) === null) return { kind: "failed", code: "reconcile_payload_changed", outcome: "outcome_unknown" };
      const action = signalActionOf(laneId, row, row.approvedBy);
      const sentBefore = claimOutcome === "sent" && claimExternalId !== null;
      const withSent = (u: { kind: "undecided"; code: string }): ReconcileDecision => (sentBefore ? { ...u, sentUnverified: true } : u);

      let conn: SignalConn;
      try {
        conn = await deps.loadWriteConnection(laneId, row.connectionId);
      } catch (e) {
        // A connection row that is gone is not "the message is gone": its own code.
        return withSent(isConnectorError(e) && e.info.kind === "not_found" ? { kind: "undecided" as const, code: "reconcile_connection_missing" } : undecidedOf(e));
      }

      let found: Awaited<ReturnType<SignalReconciler["lookup"]>>;
      try {
        found = await deps.reconciler.lookup(laneId, conn, action);
      } catch (e) {
        return withSent(undecidedOf(e));
      }
      if (found.kind === "unknown") return withSent({ kind: "undecided", code: "outcome_unknown" });
      if (found.kind === "none") {
        // The claim already recorded a timestamp, so the relay HAS sent it; "no record" then contradicts it: not a plain "not sent".
        return sentBefore ? { kind: "undecided", code: "reconcile_lookup_failed", sentUnverified: true } : { kind: "failed", code: "not_sent", outcome: "outcome_unknown" };
      }
      if (found.kind === "not_sent") return { kind: "failed", code: found.code, outcome: "outcome_unknown" };

      // the relay says the text reached the conversation (all recipients, or some): record the timestamp, then the message, then end the action
      let job: Rpc;
      try {
        job = await deps.jobRpc(laneId);
        if (claimOutcome !== "sent") {
          const sent = await job("act_claim_sent", { p_lane: laneId, p_id: row.id, p_external_id: found.timestamp });
          if (sent.error) return { kind: "undecided", code: "reconcile_record_failed" };
        } else if (claimExternalId !== found.timestamp) {
          return { kind: "failed", code: "reconcile_timestamp_mismatch", outcome: "mismatch" };
        }
        const rec = await job("signal_record_sent", { p_lane: laneId, p_action: row.id });
        if (rec.error) return { kind: "undecided", code: "reconcile_record_failed", sentUnverified: true };
      } catch {
        return { kind: "undecided", code: "reconcile_record_failed", ...(claimOutcome === "sent" ? { sentUnverified: true as const } : {}) };
      }
      if (found.kind === "partial") return { kind: "failed", code: "partial", outcome: "sent" };
      return { kind: "verified", externalId: found.timestamp, outcome: "already_applied" };
    },
  };
}
