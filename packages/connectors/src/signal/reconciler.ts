// The read side of the Signal writer for the reconcile sweep (T-397; spec 10.4): the relay's send record, asked by action id, and nothing else. It is built from the writer's own read-back (the same
// guard, the same signed request, the same reading of the results, so the sweep and the executor can never disagree) and holds no sending half at all: nothing can be sent from here, even by mistake.
// What the sweep concludes from the answer lives in the approvals module (`reconcile-signal.ts`): a record that says sent is recorded and verified; no record is `not_sent`; unknown or an unreachable
// relay is left for the next sweep, and at `reconcile_give_up_minutes` the action ends failed / `outcome_unknown`.
import { createSignalReadback, type SignalReadback, type SignalReadbackDeps } from "./writer";

export type SignalReconciler = SignalReadback;

export function createSignalReconciler(deps: SignalReadbackDeps): SignalReconciler {
  const { lookup } = createSignalReadback(deps);
  return Object.freeze({ lookup });
}
