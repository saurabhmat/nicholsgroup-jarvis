import "server-only";
// `@nichols/connectors/monday-settings` (T-378; spec 6.4): the narrow server-only surface Settings needs for the Monday row: connect, replace, check and local disconnect. No read of boards.
import type { LaneId } from "@nichols/core";
import { MONDAY_PROVIDER } from "./constants";
import { connectionStore, connectMonday, disconnectMonday, mondayReads } from "./monday-wiring";

export { connectMonday, disconnectMonday };
export {
  MONDAY_ALREADY_CONNECTED_MESSAGE,
  MONDAY_NOT_CONNECTED_MESSAGE,
  MONDAY_NOT_SET_UP_MESSAGE,
  MONDAY_OTHER_USER_MESSAGE,
  MONDAY_TOKEN_SHAPE_MESSAGE,
} from "./connect";
export { MONDAY_TOKEN_PATTERN } from "./constants";

/** `me` for the stored connection of the lane: the Monday user's name and the account slug (the row shows them; Check now). One counted request. */
export async function mondayWhoAmI(laneId: LaneId, connectionId: string, opts: { meter?: () => void; signal?: AbortSignal } = {}): Promise<{ userName: string; accountSlug: string | null }> {
  const conn = await connectionStore.findConnection(laneId, MONDAY_PROVIDER);
  if (!conn || conn.id !== connectionId) throw new Error("not connected");
  const me = await mondayReads.me(laneId, conn, opts);
  return { userName: me.userName, accountSlug: me.slug };
}
