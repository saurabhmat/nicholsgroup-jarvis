import "server-only";
// THE ONE PLACE the Signal writer is built (T-397; rule 5). Imported by `../write/index.ts` only (the connectors write subpath, which the lint rule allows packages/modules/approvals to import and nothing
// else); `signalWriter` and `signalReconciler` are restricted names whose only allowed non-test site is this file (packages/eslint-plugin/src/config.js), and write-boundary.test.ts proves the same
// from the source. It has its own guard over the real settings reader and connection loader (the read client's wiring is not imported: that file registers jobs and notices), the same Vault secret read
// and signed call as the read client, and the approvals database's claim reader and the recipient reader.
// Never called by a route, page, job or tool: the approvals executor calls `executeWrite` after a person's own press on Send and a single execution claim.
import { actionClaimReader, connectionLoader, signalActionsStore, signalSecretStore, signalSettingsReader } from "../vault/index";
import { createSignalGuard } from "./guard";
import { createSignalReconciler } from "./reconciler";
import { createSignalCall } from "./signed-call";
import { createSignalWriter } from "./writer";

const guard = createSignalGuard({ connections: { load: (laneId, id) => connectionLoader.loadConnection(laneId, id) }, settings: signalSettingsReader });
const call = createSignalCall({ secrets: signalSecretStore });

/** Sends one approved Signal message, once (`/v1/send` with the action id). Approvals only, via the write subpath. */
export const signalWriter = createSignalWriter({ guard, call, claims: actionClaimReader, recipients: signalActionsStore });
/** Recovery: the relay's send record by action id (`/v1/sent/lookup`) only. It has no `executeWrite` and no send call, so a reconciler cannot send. */
export const signalReconciler = createSignalReconciler({ guard, call });
