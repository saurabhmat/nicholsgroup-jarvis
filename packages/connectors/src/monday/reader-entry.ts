import "server-only";
// `@nichols/connectors/monday-reader` (T-378): the narrow server-only surface the Tasks routes need, and nothing else: the read operations, the company's Monday settings with their version, the lane's
// Monday connection and the daily call counter. apps/web does not import the Monday package as a whole (it holds the guarded client and the guard).
import type { LaneId } from "@nichols/core";
import type { LaneBoundConnection } from "../contract/lane-bound";
import { connectionStore, callStore, mondayReads, settingsReader } from "./monday-wiring";
import { MONDAY_PROVIDER } from "./constants";
import { guard } from "./monday-wiring";
import { createMondayWriteGuard } from "./write-guard";

export type { LaneBoundConnection };
export type { MondayReads, BoardsResult, ScanResult, ReadOptions } from "./reader";
export type { MondaySettingsView } from "./settings";
export type { MondayCallStore } from "./calls-store";
export { isDailyLimit } from "./errors";
export { mondayReads, callStore as mondayCallStore };
/** The board check of the write guard (spec 9.5 item 8) over the company's current settings and a scan for discovery: READS only (T-381: the approvals module's one user step asks it before it proposes). */
export const mondayWriteGuard = createMondayWriteGuard({ guard, reads: mondayReads });
export type { MondayWriteGuard, BoardGuardResult } from "./write-guard";

/** The company's `monday` settings with the settings version (fails closed when unreadable or malformed). */
export const mondaySettings = (laneId: LaneId) => settingsReader.read(laneId);

/** The company's newest Monday connection that is not disconnected, or null (lane-bound: it can be handed to the reads and to nothing else). */
export const findMondayConnection = (laneId: LaneId): Promise<LaneBoundConnection | null> => connectionStore.findConnection(laneId, MONDAY_PROVIDER);
