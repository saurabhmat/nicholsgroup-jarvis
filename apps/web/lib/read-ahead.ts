// T-365: "read ahead on intent": a mail's pane is prefetched when the pointer has rested on its row for 120 ms (or the row got keyboard focus, or a touch started), at most 3 at a time, never the whole list.
// A prefetch's end is not observable from here, so a started read-ahead holds its place for HOLD_MS. Pure (timers are the page's own); nothing is stored.
export const INTENT_MS = 120;
export const MAX_IN_FLIGHT = 3;
export const HOLD_MS = 4000;

export type ReadAhead = {
  /** Asks for a read-ahead of `id`: true when it may start (a place was free, or `id` already holds one). */
  start(id: string): boolean;
  inFlight(): number;
};

export function createReadAhead(limit = MAX_IN_FLIGHT, holdMs = HOLD_MS, timer: { set: (f: () => void, ms: number) => unknown } = { set: (f, ms) => setTimeout(f, ms) }): ReadAhead {
  const held = new Set<string>();
  return {
    start(id) {
      if (held.has(id)) return true;
      if (held.size >= limit) return false;
      held.add(id);
      timer.set(() => held.delete(id), holdMs);
      return true;
    },
    inFlight: () => held.size,
  };
}

/** The pointer-rest timer of one row: `enter` starts it, `leave` cancels it, `now` (focus, touch start) acts at once. `act` runs at most once per rest. */
export function createIntent(act: () => void, delayMs = INTENT_MS): { enter(): void; leave(): void; now(): void } {
  let t: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (t !== null) clearTimeout(t);
    t = null;
  };
  return {
    enter() {
      clear();
      t = setTimeout(() => {
        t = null;
        act();
      }, delayMs);
    },
    leave: clear,
    now() {
      clear();
      act();
    },
  };
}
