"use client";
// The card's "⋯" menu with "Regenerate" for the model-written combined paragraph (T-323, docs/specs/group-summary.md 6.6, 6.8). The pattern is company Home's summary menu (components/briefing-auto.tsx): a
// button with aria-expanded / aria-controls, a panel that is always rendered and hidden when closed, Escape and focus leaving close it, a 44 px trigger on phones, and an item that is aria-disabled (not
// `disabled`, so the reason stays reachable). It imports nothing but the action file, React and the router (the guard pins that): `regenerateCombinedSummary` takes no argument, so nothing about a
// company reaches the server from here.
// "Try again later" is the one wording for every pause: the daily cap, the 10-minute pause after any attempt and the 30 minutes after ANY combined attempt (including the automatic one) are the
// database's gates; none is an error and none shows a code. The state read on opening the menu (no claim, no model call) tells it what this server process already knows, in BOTH directions: a pause that
// has ended enables the item again without a reload, and a new `gate` prop (after router.refresh()) is followed. A start that answers after the menu is gone begins no poll and refreshes nothing.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { combinedSummaryState, regenerateCombinedSummary } from "@/app/group/combined-summary-actions";

const POLL_EVERY_MS = 12_000;
const POLL_FOR_MS = 3 * 60_000;
const LATER = "Try again later";

export function CombinedSummaryMenu({ gate: initialGate }: { /** A pause or the day's cap this server process already knows of when it rendered. */ gate: boolean }) {
  const router = useRouter();
  const refreshRef = useRef(router.refresh);
  const [open, setOpen] = useState(false);
  const [later, setLater] = useState(initialGate);
  const [seenGate, setSeenGate] = useState(initialGate);
  if (initialGate !== seenGate) {
    // The server rendered a different answer (after router.refresh()): follow it (state derived from a changed prop, during render).
    setSeenGate(initialGate);
    setLater(initialGate);
  }
  const [updating, setUpdating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const menuId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const polling = useRef<number | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    refreshRef.current = router.refresh;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (polling.current !== null) window.clearInterval(polling.current);
      polling.current = null;
    };
  }, []);

  const poll = useCallback(() => {
    if (polling.current !== null) return;
    const startedAt = Date.now();
    const finish = (refresh: boolean) => {
      if (polling.current !== null) window.clearInterval(polling.current);
      polling.current = null;
      setUpdating(false);
      if (refresh) refreshRef.current();
    };
    polling.current = window.setInterval(() => {
      void combinedSummaryState().then(
        (s) => {
          if (polling.current === null) return;
          if (!s.running) return finish(true);
          if (Date.now() - startedAt >= POLL_FOR_MS) finish(false);
        },
        () => finish(false),
      );
    }, POLL_EVERY_MS);
    setUpdating(true);
  }, []);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  const blocked = updating || busy || later;

  const onOpen = () => {
    const next = !open;
    setOpen(next);
    if (!next) return;
    // What this process knows now (a pause, a run that is open); the database still decides when the item is pressed.
    void combinedSummaryState().then(
      (s) => {
        setLater(s.gate !== null); // what the server knows NOW, either way
        setBusy(s.running); // a run the page started itself is open: its own line shows it; Regenerate waits
      },
      () => undefined,
    );
  };

  const onRegenerate = async () => {
    if (blocked) return;
    setMessage(null);
    let r;
    try {
      r = await regenerateCombinedSummary();
    } catch {
      if (!mounted.current) return;
      setMessage("The combined summary could not be started. Try again in a minute.");
      return;
    }
    if (!mounted.current) return; // the menu is gone: no poll, no refresh
    switch (r.kind) {
      case "started":
      case "running":
        close(true);
        poll();
        return;
      case "ready":
      case "failed":
        close(true);
        refreshRef.current();
        return;
      case "refused":
        setLater(true);
        return;
      case "not_configured":
        setMessage("The AI is not set up for this deployment yet.");
        return;
      case "unavailable":
        setMessage("The combined summary could not be started. Try again in a minute.");
        return;
      default:
        setLater(true); // "nothing": no line about why
    }
  };

  return (
    <div
      ref={wrapRef}
      className="relative flex items-center gap-2"
      onBlur={(e) => {
        // Focus left the whole control (not just moved between the trigger and the panel): close without stealing focus.
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <span role="status" aria-live="polite" data-testid="combined-summary-menu-status" className="inline-flex items-center gap-1.5 text-small text-muted-foreground empty:hidden">
        {updating ? "Updating the combined summary…" : message}
      </span>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Combined summary options"
        aria-expanded={open}
        aria-controls={menuId}
        data-testid="combined-summary-menu-button"
        onClick={onOpen}
        className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring sm:size-8"
      >
        <span aria-hidden>⋯</span>
      </button>
      <div id={menuId} hidden={!open} data-testid="combined-summary-menu" className="absolute right-0 top-11 z-20 min-w-48 rounded-md border border-border bg-card p-1 shadow-md sm:top-9">
        <button
          type="button"
          aria-disabled={blocked}
          data-testid="combined-summary-regenerate"
          onClick={() => void onRegenerate()}
          className={`flex min-h-11 w-full flex-col items-start rounded px-3 py-2 text-left text-small sm:min-h-0 ${blocked ? "cursor-not-allowed text-muted-foreground" : "text-foreground hover:bg-muted"}`}
        >
          <span>Regenerate</span>
          {blocked ? (
            <span data-testid="combined-summary-regenerate-reason" className="text-small text-muted-foreground">
              {updating || busy ? "Updating…" : LATER}
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}
