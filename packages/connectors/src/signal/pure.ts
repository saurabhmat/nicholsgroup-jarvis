// Pure helpers of the Signal connector (T-394; docs/specs/signal.md 4.3, 9.1). No server import, no secret: the variable names a company's bridge secrets go into, and how old the bridge program is.
// Nothing company-specific lives here: the names are built from the company code the caller passes (CLAUDE.md rule 2).

/** A company code as it appears in the bridge's variable names (the relay accepts `[A-Z][A-Z0-9_]{0,31}`). */
export const SIGNAL_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,31}$/;

/** The two variables of a company: `SIGNAL_LANE_<CODE>_TO_BRIDGE` (the portal signs, the bridge checks) and `SIGNAL_LANE_<CODE>_FROM_BRIDGE` (the bridge signs, the portal checks). */
export function signalVariableNames(code: string): { to: string; from: string; lanes: string } {
  if (typeof code !== "string" || !SIGNAL_CODE_PATTERN.test(code)) throw new Error("signal: a company code is required");
  return { to: `SIGNAL_LANE_${code}_TO_BRIDGE`, from: `SIGNAL_LANE_${code}_FROM_BRIDGE`, lanes: "SIGNAL_LANES" };
}

/** Spec 9.1: an amber line from 75 days after the program's release, "too old" past 90 days. */
export const SIGNAL_PROGRAM_WARN_DAYS = 75;
export const SIGNAL_PROGRAM_TOO_OLD_DAYS = 90;
export type SignalProgramState = "ok" | "warn" | "too_old";

/** Whole days from a `YYYY-MM-DD` release date to `now` (ms). A malformed date reads as too old (fail safe). */
export function programAgeDays(releasedOn: string, now: number): number {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(releasedOn) ? Date.parse(`${releasedOn}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(t)) return SIGNAL_PROGRAM_TOO_OLD_DAYS + 1;
  return Math.max(0, Math.floor((now - t) / 86_400_000));
}
export function programState(days: number): SignalProgramState {
  return days > SIGNAL_PROGRAM_TOO_OLD_DAYS ? "too_old" : days >= SIGNAL_PROGRAM_WARN_DAYS ? "warn" : "ok";
}
