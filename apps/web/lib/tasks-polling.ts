// When the Tasks page reads each company again (T-379; docs/specs/tasks-monday.md 7.3, 7.4, 7.5). PURE: times in, times out; the timers live in components/tasks/use-tasks-feed.ts.
// The interval is the company's own `refresh_seconds` (after the 80% rule), carried in each answer: never a fixed 30 seconds. A hold the server announced (`retryAt`) is waited out; at 100% of the
// daily budget, or when Monday's own daily limit is reached, there are no automatic reads until the next midnight UTC (the Refresh button is the only way, and the server bounds it).
import type { CompanyResult } from "./tasks-view-model";

/** A window that comes back into focus asks again at most this often (spec 7.3). */
export const FOCUS_MIN_GAP_MS = 30_000;
/** A company that was skipped (not connected, no such dashboard) is asked again this rarely. */
export const SKIPPED_RECHECK_MS = 300_000;
/** The wait after a failed read. */
export const FAILED_RETRY_MS = 60_000;
/** No automatic wait is longer than this after an answer (the server's reset is the next midnight UTC and its holds are at most a day; a longer wait means the browser clock is wrong). */
export const MAX_WAIT_MS = 90_000_000;
/** The longest delay one browser timer is given (a delay above 2^31-1 ms fires at once). */
export const MAX_TIMER_MS = 2_000_000_000;
/** Before the first answer says otherwise. */
export const DEFAULT_IDLE_MINUTES = 10;

/** When the timer should read this company again (ms since the epoch), or null for "not automatically". `received` is the browser clock when the answer arrived. */
export function dueAt(r: CompanyResult, received: number): number | null {
  const at = rawDueAt(r, received);
  return at === null ? null : Math.min(at, received + MAX_WAIT_MS);
}

function rawDueAt(r: CompanyResult, received: number): number | null {
  // Never sooner than SKIPPED_RECHECK_MS after the answer: a browser clock that is ahead of the reset time must not turn "wait for the reset" into a read every second.
  const day = (iso: string): number | null => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : Math.max(t + 1000, received + SKIPPED_RECHECK_MS);
  };
  switch (r.status) {
    case "skipped":
      return received + SKIPPED_RECHECK_MS;
    case "reconnect":
      return received + SKIPPED_RECHECK_MS;
    case "failed":
      return received + (r.code === "signed_out" ? SKIPPED_RECHECK_MS : FAILED_RETRY_MS);
    case "unavailable": {
      if (r.kind === "daily_limit" || r.kind === "budget") return day(r.budget.resetsAt) ?? received + SKIPPED_RECHECK_MS;
      const retry = r.retryAt ? Date.parse(r.retryAt) : Number.NaN;
      return Math.max(received + r.budget.refreshSeconds * 1000, Number.isNaN(retry) ? 0 : retry);
    }
    case "ok": {
      const b = r.answer.budget;
      // 100% of the portal's own allowance, or Monday's own daily limit: nothing automatic until the reset.
      if (b.notice === "exhausted" || b.notice === "daily_limit" || r.answer.stale?.kind === "budget" || r.answer.stale?.kind === "daily_limit") return day(b.resetsAt) ?? received + SKIPPED_RECHECK_MS;
      const retry = r.answer.stale?.retryAt ? Date.parse(r.answer.stale.retryAt) : Number.NaN;
      return Math.max(received + b.refreshSeconds * 1000, Number.isNaN(retry) ? 0 : retry);
    }
  }
}

/** The idle limit in ms: the smallest `idle_pause_minutes` of the companies that answered (a company's own setting; the page stops when the person has been away that long). */
export function idleLimitMs(results: readonly (CompanyResult | undefined)[]): number {
  let minutes = Number.POSITIVE_INFINITY;
  for (const r of results) {
    if (r?.status === "ok") minutes = Math.min(minutes, r.answer.budget.idlePauseMinutes);
    else if (r?.status === "unavailable") minutes = Math.min(minutes, r.budget.idlePauseMinutes);
  }
  return (Number.isFinite(minutes) ? minutes : DEFAULT_IDLE_MINUTES) * 60_000;
}

/** Whether the person has been away for longer than the limit. */
export const isIdle = (lastActivity: number, now: number, limitMs: number): boolean => now - lastActivity >= limitMs;
