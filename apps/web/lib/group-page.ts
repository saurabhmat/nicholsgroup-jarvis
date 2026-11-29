// The access check of the "group" view (T-306, docs/specs/group-view.md 6.4). The group is a way of looking, never a permission: its companies come ONLY from this
// request's own allowed-lane list (`guards().listLanes()`), never from the URL, a form, a cookie or storage. No argument. Group files issue no query themselves (scan test: tests/group-structure.test.ts); the lane list is the guards' own read, and
// each later section opens its company inside a shared per-company helper called with a verified member's lane id. Memoised per request.
// The group layout AND every group page call this (a layout is not re-rendered on client navigation between its pages).
import { cache } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AuthError } from "@nichols/core/auth";
import type { LaneSummary } from "@nichols/core/lanes";
import { guards } from "./guards";
import { groupLanes } from "./group-lanes";
import { readGroupSetting } from "./group-setting";

/** Frozen through and through (the object, both lists and every entry): what the access check answered cannot be changed afterwards, by type or at run time. */
export type LoadedGroup = Readonly<{ name: string; members: readonly Readonly<LaneSummary>[]; /** Every company the person may open (the switcher's list). */ lanes: readonly Readonly<LaneSummary>[]; /** The verified session's user id. */ userId: string }>;

// The objects `loadGroup()` returned, and nothing else. Module-private on purpose: there is no exported way to add to it, so a group reader that checks `isLoadedGroup` can only be given
// the result of the access check (never a hand-built `{ members }`, a spread copy or `group.lanes`).
const LOADED = new WeakSet<object>();
/** Whether `x` is exactly an object `loadGroup()` returned in this process. */
export function isLoadedGroup(x: unknown): x is LoadedGroup {
  return typeof x === "object" && x !== null && LOADED.has(x);
}

export const loadGroup = cache(async (): Promise<LoadedGroup> => {
  await connection(); // per request, never prerendered
  const g = await guards();
  let lanes: LaneSummary[];
  let userId: string;
  try {
    // The list needs a session at AAL2 (listLanes checks it); the session read is memoised by the guards, so this adds no read.
    [lanes, userId] = await Promise.all([g.listLanes(), g.requireSession().then((s) => s.userId)]);
  } catch (e) {
    if (e instanceof AuthError) {
      if (e.reason === "no_session") redirect("/sign-in");
      if (e.reason === "mfa_required") redirect("/mfa");
      redirect("/"); // forbidden: the landing page reveals nothing the person does not know
    }
    throw e; // an outage or misconfiguration is an error page, never access
  }
  const group = groupLanes(lanes, readGroupSetting());
  if (!group) redirect("/"); // option off, or fewer than two companies
  // Frozen copies: a reader checks the object and then reads its members, so the object, its lists and their entries must not be changeable after the check
  // (`members = lanes`, `members.push(...)`, `Object.assign`, `defineProperty` all throw on a frozen object in module code).
  const frozenList = (list: readonly LaneSummary[]) => Object.freeze(list.map((l) => Object.freeze({ ...l })));
  const loaded: LoadedGroup = Object.freeze({ name: group.name, members: frozenList(group.members), lanes: frozenList(lanes), userId });
  LOADED.add(loaded);
  return loaded;
});
