// The read side of the Monday writer for the reconcile sweep (T-381; spec 9.4): find and verify only. It is built from the writer's own read-back and lookups (`./writer.ts`: the same comparisons, so the
// sweep and the executor can never disagree) and holds NO write client and NO `executeWrite`: nothing can be sent from here, even by mistake. At `reconcile_give_up_minutes` the approvals sweep ends an
// action it could not decide `failed` / `outcome_unknown` ("Not sure it reached Monday: check the board before doing it again"); a missing entry is never "not sent".
import { createMondayReadback, type MondayReconciler, type ReadbackDeps } from "./writer";

export function createMondayReconciler(deps: ReadbackDeps): MondayReconciler {
  const { readback } = createMondayReadback(deps);
  return Object.freeze({ findWrite: readback.findWrite, verifyWrite: readback.verifyWrite, settleWrite: readback.settleWrite });
}
