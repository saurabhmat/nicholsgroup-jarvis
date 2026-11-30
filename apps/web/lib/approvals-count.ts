// The count of approvals waiting for the caller in one company, and the user's own `core` rpc of a lane client (approvals.ts re-exports both; it also holds the reply write path, which this file does not
// import, so a reader of the count never reaches it). Counts only; nothing here writes.
import type { Guards } from "@nichols/core/auth";
import { pendingApprovalCount, type Rpc } from "@nichols/approvals/server";

type Client = Awaited<ReturnType<Guards["requireLane"]>>["client"];

/** The user's own (RLS) `core` rpc of a lane client. */
export function coreRpc(client: Client): Rpc {
  const core = (client as unknown as { schema(s: "core"): { rpc: unknown } }).schema("core");
  return (core.rpc as Rpc).bind(core);
}

/** Waiting count for Home; 0 when the user may see none or approvals are not available (never throws). */
export async function waitingCount(g: Pick<Guards, "requireLane">, laneId: string): Promise<number> {
  try {
    const lane = await g.requireLane(laneId);
    return await pendingApprovalCount({ laneId, userId: lane.session.userId, rpc: coreRpc(lane.client) });
  } catch {
    return 0;
  }
}
