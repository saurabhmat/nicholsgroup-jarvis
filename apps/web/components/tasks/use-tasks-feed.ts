"use client";
// The live feed of the Tasks page (T-379; docs/specs/tasks-monday.md 7.3, 7.5, 12). One read per member company through that company's own snapshot route; then a timer per the company's own
// `refresh_seconds` (lib/tasks-polling.ts), only while the page is visible, again when the window comes back into focus (at most once per 30 s), and a pause when the person has been away for
// `idle_pause_minutes` ("Paused. Click anywhere to refresh."): the first touch reads again. Nothing is kept in browser storage (rule 6): the answers live in component state only.
// Not a poll of Monday: each read is answered from the server's own cache; the server bounds Monday's calls (budget, hold, Refresh limits).
// Each company's answer is applied when it arrives (a slow or hung company never holds the others; a read gives up after FETCH_DEADLINE_MS), one read at a time per company (a timer read and a focus
// read never overlap; a Refresh may, and the read that started last is the one that counts), and a failed read after a good one keeps the good answer and waits before it asks again.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchSnapshot } from "@/lib/tasks-client";
import { dueAt, FAILED_RETRY_MS, FOCUS_MIN_GAP_MS, idleLimitMs, isIdle, MAX_TIMER_MS } from "@/lib/tasks-polling";
import { dashboardsOfResults, refreshAllowedAtOf, type CompanyResult, type Member, type MergedDashboard } from "@/lib/tasks-view-model";

type Results = Record<string, CompanyResult | undefined>;

export type Feed = {
  results: Results;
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
  /** The dashboards last known for these members (settings data: ids, titles, icons), kept across a dashboard change and across failed reads so the switcher stays usable. */
  dashboards: MergedDashboard[];
  /** The latest time (ms) a company has asked Refresh to wait for, or null; the button is off until then. */
  refreshAllowedAt: number | null;
};

const ACTIVITY_EVENTS = ["pointermove", "pointerdown", "keydown", "touchstart", "wheel"] as const;
/** At 100% of the budget or Monday's daily limit nothing is read automatically (not on a timer, not on focus). */
const noAutomatic = (r: CompanyResult | undefined): boolean => (r?.status === "ok" && (r.answer.budget.notice === "exhausted" || r.answer.budget.notice === "daily_limit")) || (r?.status === "unavailable" && (r.kind === "daily_limit" || r.kind === "budget"));

export function useTasksFeed(members: readonly Member[], asked: string | null): Feed {
  const [results, setResults] = useState<Results>({});
  const [chosen, setChosen] = useState<string | null>(asked);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [justRefreshed, setJustRefreshed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [known, setKnown] = useState<{ key: string; list: MergedDashboard[] }>({ key: "", list: [] });
  /** Moved when the timer fired with nothing due, so that it is set again. */
  const [rearm, setRearm] = useState(0);

  const codesKey = members.map((m) => m.code).join(",");
  const codes = useMemo(() => (codesKey === "" ? [] : codesKey.split(",")), [codesKey]);
  const codesRef = useRef<readonly string[]>(codes);
  const dash = useRef<string | null>(asked);
  const epoch = useRef(0);
  const aborts = useRef(new Set<AbortController>());
  const received = useRef<Record<string, number>>({});
  /** After a failed read that kept the shown answer: the company is not asked again before this time (ms). */
  const retryAt = useRef<Record<string, number>>({});
  /** The number of the newest read of each company: only that read's answer is applied. */
  const seqs = useRef<Record<string, number>>({});
  /** Reads in flight per company (a read that is not a Refresh waits for the one running). */
  const inflight = useRef(new Map<string, number>());
  const latest = useRef(results);
  const lastRun = useRef(0);
  const lastActivity = useRef(0);
  const pausedRef = useRef(false);
  const behind = useRef(false); // a timer fired while the page was hidden: read when it is visible again

  const store = useCallback((next: Results) => {
    latest.current = next;
    setResults(next);
    const list = dashboardsOfResults(codesRef.current, next);
    if (list.length > 0) setKnown({ key: codesRef.current.join(","), list });
  }, []);

  /** One answer lands: it is applied at once unless a newer read of that company has started. */
  const apply = useCallback(
    (code: string, r: CompanyResult, seq: number, refresh: boolean) => {
      if (seqs.current[code] !== seq) return;
      const t = Date.now();
      // A failed read keeps what the page already shows (the "Synced <time>" line, drawn from the answer's own time, keeps growing); the company is asked again only after a wait.
      // Not when the server said 401/403: the person may no longer open that company, so its boards leave the page (a reload would not show them either).
      if (r.status === "failed" && r.code !== "signed_out" && latest.current[code]?.status === "ok") {
        retryAt.current[code] = t + FAILED_RETRY_MS;
        store({ ...latest.current });
        return;
      }
      retryAt.current[code] = 0;
      received.current[code] = t;
      const next = { ...latest.current, [code]: r };
      store(next);
      // ... and when no company is left answering, the kept dashboard list goes too.
      if (r.status === "failed" && r.code === "signed_out" && !Object.values(next).some((x) => x?.status === "ok")) setKnown({ key: "", list: [] });
      if (r.status === "ok") {
        setLoading(false);
        setJustRefreshed((was) => (refresh ? was || r.answer.justRefreshed : false));
      }
    },
    [store],
  );

  /** Reads `which` companies for the shown dashboard, each answer applied as it arrives; the page moving on meanwhile drops the rest. */
  const run = useCallback(
    async (which: readonly string[], refresh: boolean): Promise<void> => {
      const my = epoch.current;
      const flight = inflight.current;
      const list = refresh ? which : which.filter((c) => (flight.get(c) ?? 0) === 0);
      if (list.length === 0) {
        if (refresh) setRefreshing(false);
        return;
      }
      const ac = new AbortController();
      aborts.current.add(ac);
      lastRun.current = Date.now();
      /** Reads one company for dashboard `d` and applies the answer; returns the answer (null when the page moved on). */
      const settle = async (code: string, d: string | null, ask: boolean): Promise<CompanyResult | null> => {
        const seq = (seqs.current[code] = (seqs.current[code] ?? 0) + 1);
        flight.set(code, (flight.get(code) ?? 0) + 1);
        try {
          const r = await fetchSnapshot(code, d, ask, ac.signal);
          if (epoch.current !== my) return null;
          // Without a dashboard asked for, companies answer with their own default: the first answering company's wins.
          if (d === null && dash.current === null && r.status === "ok") {
            dash.current = r.answer.dashboard;
            setChosen(r.answer.dashboard);
          }
          apply(code, r, seq, refresh);
          return r;
        } finally {
          flight.set(code, Math.max(0, (flight.get(code) ?? 1) - 1));
        }
      };
      try {
        const asked0 = dash.current;
        // Only this first read carries the Refresh flag: the follow-up reads below are ordinary ones (one press = one Refresh per company).
        const first = await Promise.all(list.map((c) => settle(c, asked0, refresh)));
        if (epoch.current !== my) return;
        let again = list;
        // The address named a dashboard that no company has (or settings changed while the page was open): the default dashboard is shown, never another one by guess.
        if (asked0 !== null && first.length > 0 && first.every((r) => r?.status === "skipped") && first.some((r) => r?.status === "skipped" && r.why === "not_found")) {
          dash.current = null;
          setChosen(null);
          await Promise.all(list.map((c) => settle(c, null, false)));
          if (epoch.current !== my) return;
        } else if (asked0 !== null) {
          again = [];
        }
        // Companies whose own default differs from the one chosen are read again for it (when they have it).
        const pick = dash.current;
        if (pick !== null && again.length > 0) {
          const second = again.filter((c) => {
            const r = latest.current[c];
            return r?.status === "ok" && r.answer.dashboard !== pick && r.answer.dashboards.some((d) => d.id === pick);
          });
          if (second.length > 0) {
            await Promise.all(second.map((c) => settle(c, pick, false)));
            if (epoch.current !== my) return;
          }
        }
      } finally {
        aborts.current.delete(ac);
        if (epoch.current === my) {
          setLoading(false);
          if (refresh) setRefreshing(false);
        }
      }
    },
    [apply],
  );

  // A new dashboard asked for (or other members): start again from nothing.
  useEffect(() => {
    epoch.current += 1;
    for (const a of aborts.current) a.abort();
    aborts.current.clear();
    codesRef.current = codes;
    dash.current = asked;
    received.current = {};
    retryAt.current = {};
    seqs.current = {};
    inflight.current = new Map();
    /* eslint-disable react-hooks/set-state-in-effect -- a new dashboard (or members) starts the feed again from nothing */
    setChosen(asked);
    store({});
    setLoading(true);
    setRefreshing(false);
    setJustRefreshed(false);
    setPaused(false);
    /* eslint-enable react-hooks/set-state-in-effect */
    pausedRef.current = false;
    lastActivity.current = Date.now();
    void run(codes, false);
    const live = aborts.current;
    return () => {
      epoch.current += 1;
      for (const a of live) a.abort();
      live.clear();
    };
  }, [asked, codes, run, store]);

  // The timer: the earliest time any company is due, only while visible and not paused.
  useEffect(() => {
    if (paused) return undefined;
    const due = codes
      .map((c) => {
        const r = results[c];
        const base = r && received.current[c] !== undefined ? dueAt(r, received.current[c] as number) : null;
        return base === null ? null : { code: c, at: Math.max(base, retryAt.current[c] ?? 0) };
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
      // Nothing is due (the wait was longer than one timer may be, or the clock moved): set the timer again, never read everything instead.
      if (which.length === 0) setRearm((n) => n + 1);
      else void run(which, false);
      // A delay above 2^31-1 ms would fire at once in a browser: never longer than MAX_TIMER_MS.
    }, Math.min(MAX_TIMER_MS, Math.max(1000, next - Date.now())));
    return () => clearTimeout(id);
  }, [results, paused, codes, run, rearm]);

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
        const which = codes.filter((c) => !noAutomatic(latest.current[c]));
        if (which.length > 0) void run(which, false);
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
  }, [codes, run]);

  // The browser clock for relative times.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const refresh = useCallback(() => {
    setRefreshing(true);
    setJustRefreshed(false);
    lastActivity.current = Date.now();
    void run(codes, true);
  }, [codes, run]);

  const refreshAllowedAt = useMemo(() => refreshAllowedAtOf(results, 0), [results]);
  const dashboards = known.key === codesKey ? known.list : [];
  return { results, chosen, loading, refreshing, paused, justRefreshed, refresh, now, dashboards, refreshAllowedAt };
}
