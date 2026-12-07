"use client";
// The live feed of the Tasks page (T-379; docs/specs/tasks-monday.md 7.3, 7.5, 12). One read per member company through that company's own snapshot route; then a timer per the company's own
// `refresh_seconds` (lib/tasks-polling.ts), only while the page is visible, again when the window comes back into focus (at most once per 30 s), and a pause when the person has been away for
// `idle_pause_minutes` ("Paused. Click anywhere to refresh."): the first touch reads again. Nothing is kept in browser storage (rule 6): the answers live in component state only.
// Not a poll of Monday: each read is answered from the server's own cache; the server bounds Monday's calls (budget, hold, Refresh limits).
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSnapshot } from "@/lib/tasks-client";
import { dueAt, FOCUS_MIN_GAP_MS, idleLimitMs, isIdle } from "@/lib/tasks-polling";
import type { CompanyResult, Member } from "@/lib/tasks-view-model";

export type Feed = {
  results: Record<string, CompanyResult | undefined>;
  /** The dashboard every company is being read for (the one asked, or the first answering company's default). */
  chosen: string | null;
  loading: boolean;
  refreshing: boolean;
  paused: boolean;
  /** The last Refresh was answered with the cached snapshot because one had just been made. */
  justRefreshed: boolean;
  refresh: () => void;
  /** The browser clock, moved every 30 s (for "Synced 2 min ago" and countdowns). */
  now: number;
};

const ACTIVITY_EVENTS = ["pointermove", "pointerdown", "keydown", "touchstart", "wheel"] as const;
/** At 100% of the budget or Monday's daily limit nothing is read automatically (not on a timer, not on focus). */
const noAutomatic = (r: CompanyResult | undefined): boolean => (r?.status === "ok" && (r.answer.budget.notice === "exhausted" || r.answer.budget.notice === "daily_limit")) || (r?.status === "unavailable" && (r.kind === "daily_limit" || r.kind === "budget"));

export function useTasksFeed(members: readonly Member[], asked: string | null): Feed {
  const [results, setResults] = useState<Record<string, CompanyResult | undefined>>({});
  const [chosen, setChosen] = useState<string | null>(asked);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [justRefreshed, setJustRefreshed] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const codes = members.map((m) => m.code);
  const codesKey = codes.join(",");
  const dash = useRef<string | null>(asked);
  const epoch = useRef(0);
  const aborts = useRef(new Set<AbortController>());
  const received = useRef<Record<string, number>>({});
  const latest = useRef(results);
  const lastRun = useRef(0);
  const lastActivity = useRef(0);
  const pausedRef = useRef(false);
  const behind = useRef(false); // a timer fired while the page was hidden: read when it is visible again

  const store = useCallback((next: Record<string, CompanyResult | undefined>) => {
    latest.current = next;
    setResults(next);
  }, []);

  /** Reads `which` companies for the shown dashboard; applies the answers unless the page moved on meanwhile. */
  const run = useCallback(
    async (which: readonly string[], refresh: boolean): Promise<void> => {
      const my = epoch.current;
      const ac = new AbortController();
      aborts.current.add(ac);
      lastRun.current = Date.now();
      const read = (list: readonly string[], d: string | null, r: boolean) => Promise.all(list.map(async (code) => [code, await fetchSnapshot(code, d, r, ac.signal)] as const));
      try {
        let got = await read(which, dash.current, refresh);
        if (epoch.current !== my) return;
        // The address named a dashboard that no company has (or settings changed while the page was open): the default dashboard is shown, never another one by guess.
        if (dash.current !== null && got.length > 0 && got.every(([, r]) => r.status === "skipped") && got.some(([, r]) => r.status === "skipped" && r.why === "not_found")) {
          dash.current = null;
          setChosen(null);
          got = await read(which, null, refresh);
          if (epoch.current !== my) return;
        }
        // Without a dashboard asked for, companies answer with their own default: the first answering company's wins and the others are read again for it (when they have it).
        if (dash.current === null) {
          const first = got.find(([, r]) => r.status === "ok");
          const pick = first && first[1].status === "ok" ? first[1].answer.dashboard : null;
          if (pick !== null) {
            dash.current = pick;
            setChosen(pick);
            const again = got.filter(([, r]) => r.status === "ok" && r.answer.dashboard !== pick && r.answer.dashboards.some((d) => d.id === pick)).map(([c]) => c);
            if (again.length > 0) {
              const second = await read(again, pick, refresh);
              if (epoch.current !== my) return;
              got = got.map(([c, r]) => second.find(([c2]) => c2 === c) ?? ([c, r] as const));
            }
          }
        }
        const t = Date.now();
        const next = { ...latest.current };
        for (const [code, r] of got) {
          // A failed read keeps what the page already shows (the "Synced <time>" line grows); it does not blank a working page.
          const had = next[code];
          if (r.status === "failed" && had?.status === "ok") continue;
          next[code] = r;
          received.current[code] = t;
        }
        store(next);
        if (refresh) setJustRefreshed(got.some(([, r]) => r.status === "ok" && r.answer.justRefreshed));
      } finally {
        aborts.current.delete(ac);
        if (epoch.current === my) {
          setLoading(false);
          if (refresh) setRefreshing(false);
        }
      }
    },
    [store],
  );

  // A new dashboard asked for (or other members): start again from nothing.
  useEffect(() => {
    epoch.current += 1;
    for (const a of aborts.current) a.abort();
    aborts.current.clear();
    dash.current = asked;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a new dashboard (or members) starts the feed again from nothing
    setChosen(asked);
    received.current = {};
    store({});
    setLoading(true);
    setPaused(false);
    pausedRef.current = false;
    lastActivity.current = Date.now();
    void run(codesKey === "" ? [] : codesKey.split(","), false);
    const live = aborts.current;
    return () => {
      epoch.current += 1;
      for (const a of live) a.abort();
      live.clear();
    };
  }, [asked, codesKey, run, store]);

  // The timer: the earliest time any company is due, only while visible and not paused.
  useEffect(() => {
    if (paused) return undefined;
    const due = codes
      .map((c) => {
        const r = results[c];
        const at = r && received.current[c] !== undefined ? dueAt(r, received.current[c] as number) : null;
        return at === null ? null : { code: c, at };
      })
      .filter((x): x is { code: string; at: number } => x !== null);
    if (due.length === 0) return undefined;
    const next = Math.min(...due.map((d) => d.at));
    const id = setTimeout(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        behind.current = true;
        return;
      }
      if (isIdle(lastActivity.current, Date.now(), idleLimitMs(codes.map((c) => latest.current[c])))) {
        pausedRef.current = true;
        setPaused(true);
        return;
      }
      const t = Date.now();
      const which = due.filter((d) => d.at <= t).map((d) => d.code);
      void run(which.length > 0 ? which : codes, false);
    }, Math.max(1000, next - Date.now()));
    return () => clearTimeout(id);
    // `results` carries the answers that set the schedule; `codes` follows `codesKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, paused, codesKey, run]);

  // Visible again and focus: read again, at most once per 30 s; the first touch after a pause reads at once.
  useEffect(() => {
    const again = () => {
      if (pausedRef.current) return;
      const t = Date.now();
      if (isIdle(lastActivity.current, t, idleLimitMs(codes.map((c) => latest.current[c])))) {
        pausedRef.current = true;
        setPaused(true);
        return;
      }
      if (t - lastRun.current < FOCUS_MIN_GAP_MS && !behind.current) return;
      behind.current = false;
      const which = codes.filter((c) => !noAutomatic(latest.current[c]));
      if (which.length > 0) void run(which, false);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") again();
    };
    const touch = () => {
      lastActivity.current = Date.now();
      if (pausedRef.current) {
        pausedRef.current = false;
        setPaused(false);
        void run(codes, false);
      }
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", onVisible);
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, touch, { passive: true });
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", onVisible);
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, touch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codesKey, run]);

  // The browser clock for relative times.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const refresh = useCallback(() => {
    setRefreshing(true);
    lastActivity.current = Date.now();
    void run(codesKey === "" ? [] : codesKey.split(","), true);
  }, [codesKey, run]);

  return { results, chosen, loading, refreshing, paused, justRefreshed, refresh, now };
}
