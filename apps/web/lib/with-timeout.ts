// T-360: bound the time of one step. The promise is raced against a limit; at the limit the result is `onTimeout` (a value the caller chose, never a throw).
// The timer is always cleared, and the rejection of a step that finishes late is swallowed (no unhandled rejection). A step that rejects BEFORE the limit rejects here too: the caller decides.
export async function withTimeout<T, F>(step: Promise<T>, ms: number, onTimeout: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<F>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout), ms);
  });
  step.catch(() => undefined); // a late failure after the limit has nobody to hear it
  try {
    return await Promise.race([step, limit]);
  } finally {
    clearTimeout(timer);
  }
}
