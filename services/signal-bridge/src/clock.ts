// Time and timers behind one small interface so the lock, the supervisor and the periodic checks are tested with a fake
// clock, never by waiting (T-390). Every real interval and timeout is unref'd: a test run, or a closing relay, ends by itself.
export type Scheduler = {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** repeats `fn` every `ms`; returns the function that stops it */
  every(ms: number, fn: () => void): () => void;
  /** runs `fn` once after `ms`; returns the function that cancels it */
  after(ms: number, fn: () => void): () => void;
};

export const realScheduler: Scheduler = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms).unref();
    }),
  every(ms, fn) {
    const t = setInterval(fn, ms);
    t.unref();
    return () => clearInterval(t);
  },
  after(ms, fn) {
    const t = setTimeout(fn, ms);
    t.unref();
    return () => clearTimeout(t);
  },
};
