"use client";
// The automatic start of the model-written combined paragraph on group Home (T-323, docs/specs/group-summary.md 6.6, 6.8). The server mounts this ONLY when its own render found two or more qualifying
// companies, the AI set up and no paragraph that matches the current summaries. It imports nothing but the action file, React and the router (the guard pins that).
//   * on mount, ONCE per page load, it asks the server to start (ensureCombinedSummary: no argument; the server takes the companies from the session and the database decides every gate). A
//     router.refresh() does not run the effect again: the component stays mounted, the effect has no changing dependency, and a ref covers React strict mode's second mount. A module-level time keeps a REMOUNT
//     (a client navigation back to group Home) from asking more than once in 10 minutes. It is never called from a server render.
//   * while a run is open it shows "Updating the combined summary…" (nothing else: the page, including Part A, stays as it is) and polls the cheap state every 12 s for at most 3 minutes; when the run has
//     ended it refreshes the page ONCE. A start that was refused, a person who does not qualify and an AI that is not set up show nothing here (the menu and the card say what there is to say).
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { combinedSummaryState, ensureCombinedSummary } from "@/app/group/combined-summary-actions";

const POLL_EVERY_MS = 12_000;
const POLL_FOR_MS = 3 * 60_000;
const ENSURE_GUARD_MS = 10 * 60_000;
let lastEnsureAt = 0;

export function CombinedSummaryAuto({ running }: { /** The server saw a run open when it rendered: poll it, do not start another. */ running: boolean }) {
  const router = useRouter();
  const refreshRef = useRef(router.refresh);
  const [updating, setUpdating] = useState(false);
  const triggered = useRef(false);
  const mounted = useRef(false);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => {
    refreshRef.current = router.refresh;
  });

  const poll = useCallback(() => {
    if (stop.current) return;
    const startedAt = Date.now();
    let live = true;
    const finish = (refresh: boolean) => {
      if (!live) return;
      live = false;
      window.clearInterval(timer);
      stop.current = null;
      setUpdating(false);
      if (refresh) refreshRef.current();
    };
    const timer = window.setInterval(() => {
      void combinedSummaryState().then(
        (s) => {
          if (!live) return;
          if (!s.running) return finish(true); // saved, failed or refused: one refresh
          if (Date.now() - startedAt >= POLL_FOR_MS) finish(false);
        },
        () => finish(false),
      );
    }, POLL_EVERY_MS);
    stop.current = () => finish(false);
    setUpdating(true);
  }, []);

  // Runs on every mount (React strict mode mounts, unmounts and mounts again in development): it keeps `mounted` true and polls a run the server saw open. Leaving stops the poll.
  useEffect(() => {
    mounted.current = true;
    if (running) poll();
    return () => {
      mounted.current = false;
      stop.current?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `running` is the server's answer at render: read at mount only
  }, [poll]);

  // The start: ONCE per page load (the ref also covers strict mode's second mount).
  useEffect(() => {
    if (triggered.current) return;
    triggered.current = true;
    if (running) return; // a run is open already: the effect above polls it
    const now = Date.now();
    if (now - lastEnsureAt < ENSURE_GUARD_MS) return;
    lastEnsureAt = now;
    void ensureCombinedSummary().then(
      (r) => {
        if (!mounted.current) return; // answered after the component was gone: no poll, no refresh
        if (r.kind === "started" || r.kind === "running") poll();
        else if (r.kind === "ready" || r.kind === "failed") refreshRef.current();
      },
      () => undefined,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately once per page load
  }, []);

  return (
    <p role="status" aria-live="polite" data-testid="combined-summary-status" className="text-small text-muted-foreground empty:hidden">
      {updating ? (
        <span data-testid="combined-summary-updating" className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2 animate-pulse rounded-full bg-muted-foreground" />
          Updating the combined summary…
        </span>
      ) : null}
    </p>
  );
}
