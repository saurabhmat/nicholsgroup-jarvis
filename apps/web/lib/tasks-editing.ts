// What THIS person may do to Monday in one company, for the Tasks page (T-382; docs/specs/tasks-monday.md 6.3, 9.5, 11.4). Pure over the company's facts and the person's verified session: the same gates as the
// database in the same order (`mondayEditingGate`, `@nichols/approvals/server`), then the age of the authenticator step-up against the company's Monday window. It reads nothing, proposes nothing and calls no
// Monday API. These flags only decide what the page DRAWS: the route, the database and the writer decide again at every save (the page may be stale, or the person's role may have changed).
import { mondayEditingGate, type MondayEditingFacts } from "@nichols/approvals/server";
import type { TasksEditing } from "./tasks-types";

/** The facts could not be read: the page keeps what it knew (an editor being typed in is never unmounted); on a first load it says "Editing is not available right now." */
export const EDITING_UNREADABLE: TasksEditing = { allowed: false, reason: "unavailable", unlocked: false, unlockedUntil: null };

/** A person who may not edit anything (read-only callers). */
export const editingOff = (isOwner: boolean): TasksEditing => ({ allowed: false, reason: isOwner ? "not_live" : "not_owner", unlocked: false, unlockedUntil: null });

/**
 * `mfaVerifiedAtS`: when the person last entered an authenticator code (epoch seconds, the verified `amr` claim), or null. A time in the future (more than 30 s of clock skew) does not count, exactly like the
 * step-up guard. `nowMs` is the server clock.
 */
export function editingOf(facts: MondayEditingFacts, isOwner: boolean, mfaVerifiedAtS: number | null, nowMs: number): TasksEditing {
  const reason = mondayEditingGate(facts, isOwner);
  if (reason !== null) return { allowed: false, reason, unlocked: false, unlockedUntil: null };
  const nowS = Math.floor(nowMs / 1000);
  const at = mfaVerifiedAtS;
  const unlocked = at !== null && Number.isFinite(at) && nowS - at <= facts.stepUpMaxAgeS && at - nowS <= 30;
  return { allowed: true, reason: null, unlocked, unlockedUntil: unlocked ? new Date((at as number) * 1000 + facts.stepUpMaxAgeS * 1000).toISOString() : null };
}
