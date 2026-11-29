// Group Home fan-out (T-308, docs/specs/group-view.md 8). THE ONE PLACE where the group view reaches the companies' data. A group file never issues a query: every read is an
// EXISTING per-company loader (the ones company Home uses), called once per member company with that member's lane id, and ONLY through `perLane` below. The members come
// from `loadGroup().members` (this request's own allowed-lane list), never from the URL, a form or storage. Two companies share one database and one user token, so a read
// without a lane filter would return both companies' rows mixed: nothing here may ever take a list of lanes or "group". `tests/group-structure.test.ts` scans this folder and
// `lib/group-home.test.ts` proves, with fake loaders, who is called and with what.
// One company failing never hides or delays another: each member's read is its own promise that never rejects; a failure is that company's `unavailable` (or `no_access`
// when its own check refused), logged with the lane id, the section and an error NAME only.
import { AuthError, type Guards } from "@nichols/core/auth";
import type { LaneSummary } from "@nichols/core/lanes";
import { firstNameFor } from "./first-name";
import { guards } from "./guards";

/** The per-company loaders the group Home uses, by name, so a test can replace each with a fake. The real ones are the loaders company Home calls. */
export type GroupDeps = {
  guards: () => Promise<Guards>;
  firstNameFor: (g: Pick<Guards, "requireLane">, laneId: string) => Promise<string | undefined>;
};
export const realDeps: GroupDeps = { guards, firstNameFor };

/** A member company as the group sections carry it: its code and display name from the lane record (never from row content). */
export type GroupMember = Pick<LaneSummary, "laneId" | "name">;

/** What one company's read answered, before the company is attached. */
export type LaneOutcome<T> = { state: "ok"; value: T } | { state: "unavailable" | "no_access" | "hidden" };

/** One company's result: always says which company it belongs to. `hidden`: the company's own module list hides the part; `no_access`: its role or check gives nothing. */
export type LaneResult<T> = { laneId: string; laneName: string } & LaneOutcome<T>;

/** Lane codes are upper-case letters (the router, the database and ENABLED_LANES); anything else is never passed to a loader. */
export const LANE_CODE = /^[A-Z]{1,8}$/;

export const hiddenLane = { state: "hidden" } as const;
export const noAccessLane = { state: "no_access" } as const;
export const okLane = <T>(value: T): LaneOutcome<T> => ({ state: "ok", value });

const errorKind = (e: unknown): string => (e instanceof Error ? e.constructor.name : typeof e);

/**
 * Runs `read` once for each member company, in parallel, with that member's lane id and nothing else. Returns one promise per member, in member order; none of them rejects.
 * A member whose code is not a plain lane code is not read at all. `section` names the part of the page, for the log line only.
 */
export function perLane<T>(group: { readonly members: readonly GroupMember[] }, section: string, read: (laneId: string) => Promise<LaneOutcome<T>>): Promise<LaneResult<T>>[] {
  return group.members.map(async (m): Promise<LaneResult<T>> => {
    const { laneId, name: laneName } = m;
    if (typeof laneId !== "string" || !LANE_CODE.test(laneId)) return { laneId: String(laneId), laneName, state: "unavailable" };
    try {
      const out = await read(laneId);
      return { laneId, laneName, ...out } as LaneResult<T>;
    } catch (e) {
      // Only the lane id, the section and the error NAME (never a message, subject, name or figure).
      const error = errorKind(e);
      console.warn("[group] section unavailable", { laneId, section, error });
      return { laneId, laneName, state: e instanceof AuthError ? "no_access" : "unavailable" };
    }
  });
}

/** Waits for every company's answer (they never reject): for the merged lists, which need all members. */
export function settled<T>(results: readonly Promise<LaneResult<T>>[]): Promise<LaneResult<T>[]> {
  return Promise.all(results);
}

/**
 * The greeting's first name: the person's own profile row, read through the FIRST member's lane check (the same row whichever company is asked). One read, one member, through
 * `perLane`. Undefined when it cannot be read: the greeting then has no name.
 */
export async function groupFirstName(group: { readonly members: readonly GroupMember[] }, deps: GroupDeps = realDeps): Promise<string | undefined> {
  const first = group.members.slice(0, 1);
  const [result] = await settled(
    perLane({ members: first }, "greeting", async (laneId) => {
      const name = await deps.firstNameFor(await deps.guards(), laneId);
      return okLane(name);
    }),
  );
  return result?.state === "ok" ? result.value : undefined;
}
