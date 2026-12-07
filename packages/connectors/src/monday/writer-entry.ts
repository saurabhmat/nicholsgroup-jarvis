import "server-only";
// THE ONE PLACE the Monday write client and the Monday writer are built (T-381; rule 5). Imported by `../write/index.ts` only (the connectors write subpath, which the lint rule allows
// packages/modules/approvals to import and nothing else); `createMondayWriteClient` and `mondayWriter` are restricted names whose only allowed non-test site is this file (packages/eslint-plugin/src/config.js),
// and write-boundary.test.ts proves the same from the source. It shares the guard, the Vault token read, the reads and the error sink of the read client (./monday-wiring.ts).
// Never called by a route, page, job or tool: the approvals executor calls `executeWrite` after a person's approval of the exact payload and a single execution claim.
import { actionClaimReader, mondayActionsStore, mondayCallStore } from "../vault/index";
import { errors, guard, mondayReads, onReconnectRequired, getToken } from "./monday-wiring";
import { createMondayReconciler } from "./reconciler";
import { createMondayWriter } from "./writer";
import { createMondayWriteClient } from "./write-client";

/** Every Monday request counts against the company's daily allowance, writes included (spec 7.5): best effort, never blocks or fails a write. */
const meter = (laneId: Parameters<typeof mondayCallStore.add>[0]): void => void mondayCallStore.add(laneId, 1).catch(() => undefined);

/** Sends one approved Monday change (update, move, archive, create, subitem, comment), reads it back and looks it up after an unknown outcome. Approvals only, via the write subpath. */
export const mondayWriter = createMondayWriter({
  guard,
  reads: mondayReads,
  write: createMondayWriteClient({ guard, vault: { getToken }, errors, onReconnectRequired }),
  claims: actionClaimReader,
  claimed: mondayActionsStore,
  meter,
});
/** Recovery: the writer's read side only (lookup and read-back). It has no `executeWrite` and no write client, so a reconciler cannot write. */
export const mondayReconciler = createMondayReconciler({ guard, reads: mondayReads, claimed: mondayActionsStore, meter });
