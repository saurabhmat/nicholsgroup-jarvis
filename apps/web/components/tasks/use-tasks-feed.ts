"use client";
// The live feed of the Tasks page (T-379; docs/specs/tasks-monday.md 7.3, 7.5, 12). One read per member company through that company's own snapshot route; then a timer per the company's own
// `refresh_seconds` (lib/tasks-polling.ts), only while the page is visible, again when the window comes back into focus (at most once per 30 s), and a pause when the person has been away for
// `idle_pause_minutes` ("Paused. Click anywhere to refresh."): the first touch reads again. Nothing is kept in browser storage (rule 6): the answers live in component state only.
// Not a poll of Monday: each read is answered from the server's own cache; the server bounds Monday's calls (budget, hold, Refresh limits).
// Each company's answer is applied when it arrives (a slow or hung company never holds the others; a read gives up after FETCH_DEADLINE_MS), one read at a time per company (a timer read and a focus
// read never overlap; a Refresh may, and the read that started last is the one that counts), and a failed read after a good one keeps the good answer and waits before it asks again.
// Writes into the portal's own tables (T-380, `write`): the page shows the change at once by laying the pending writes over the answers (overlayWrites), so an answer that lands while a write is in flight
// never shows the old value. A write that failed is taken off at once (the old value is back) and one fixed line is shown. A write that was saved stays laid over the answers until a read that BEGAN after
// it ended has landed (the per-company read numbers decide: an older read that was already running may still carry the old value); the feed asks for that read at once.
// Monday edits (T-382, `edit`) ride the SAME mechanism: one pending entry per change, one request per company at a time (the chain), the change laid over every answer until a read that began after it ended
// has landed (so an answer that lands mid-save never flashes the old value and the saved value is never lost), one reread when the last save of the company ends. A refusal takes the change off at once
// and shows one fixed sentence; "not sure it arrived" keeps it until the reread; a lapsed authenticator window puts the company back to "Unlock editing" without touching what is shown.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchSnapshot, postEdit, postPortal } from "@/lib/tasks-client";
import { mondayReasonText } from "@nichols/approvals/monday-intent";
import { editSignature, endOf, type EditEnd, type EditItem } from "@/lib/tasks-edit";
import { dueAt, FAILED_RETRY_MS, FOCUS_MIN_GAP_MS, idleLimitMs, isIdle, MAX_TIMER_MS } from "@/lib/tasks-polling";
import type { PortalWrite } from "@/lib/tasks-portal-schema";
import { dashboardsOfResults, overlayWrites, portalErrorText, refreshAllowedAtOf, type CompanyResult, type Member, type MergedDashboard, type PendingEdit, type PendingWrite } from "@/lib/tasks-view-model";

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
  /** Writes into the portal's own tables: one POST to that company's own route, shown at once, put back on a refusal. */
  write: (code: string, write: PortalWrite) => void;
  /** At least one write has not been answered yet. */
  saving: boolean;
  /** The one fixed line of the last refused write, or null. */
  saveError: string | null;
  dismissSaveError: () => void;
  /**
   * T-382: Monday edits to one company's own route. Each item is one intent (made with the schema of `@nichols/approvals/monday-intent`, its own request id) and what it shows at once. One request carries all
   * the items (an archive is sent in chunks of ten by the caller). The same change while it is still in flight is ignored (a double click: the promise answers an empty list). The promise answers how each
   * item ended (the composer clears its text only for a saved comment).
   */
  edit: (code: string, items: readonly EditItem[]) => Promise<readonly EditEnd[]>;
  /** A Monday edit has not been answered yet ("Saving to Monday…"). */
  savingMonday: boolean;
  /** One fixed line for a refusal made in the page itself (a value the server would refuse), shown in the same red line as a failed save. */
  notice: (text: string) => void;
  /** Companies whose saved edits were dropped after 10 minutes without a fresh answer: "Showing Monday's last known values." until the next fresh answer. */
  lastKnown: ReadonlySet<string>;
};
export type { EditItem };
/** An edit that a fresh answer has not yet confirmed is laid over answers for at most this long (then the plain "last known values" line). */
const OVERLAY_MAX_MS = 10 * 60_000;
/** Another read when an answer was not fresh enough to retire a saved edit. */
/** The waits between the rereads asked for after a save: 3 s, 6 s, 12 s, 24 s, then 30 s. */
export const EDIT_REREAD_WAITS_MS: readonly number[] = [3000, 6000, 12_000, 24_000, 30_000];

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
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pendingList, setPendingList] = useState<PendingWrite[]>([]);
  /** Companies whose Monday step-up lapsed while the page was open (a save answered `step_up_required`): their editors go back to "Unlock editing" until a fresh answer says otherwise. */
  const [relocked, setRelocked] = useState<ReadonlySet<string>>(new Set());
  const [lastKnown, setLastKnown] = useState<ReadonlySet<string>>(new Set());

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
  /** The same list as `pendingList`, for the callbacks that must see the newest one (see the header). Changed only through `setPending`. */
  const pending = useRef<PendingWrite[]>([]);
  const nextWrite = useRef(0);
  /** Companies that want a read as soon as the one running ends (a write was saved meanwhile). */
  const rereadAfter = useRef(new Set<string>());
  const mounted = useRef(false);
  /** The timer that asks for the read after a saved write (cleared on unmount). */
  const rereadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Each company's writes are sent one after the other: the tail of that company's chain. */
  const chains = useRef<Record<string, Promise<unknown>>>({});
  const runRef = useRef<(which: readonly string[], refresh: boolean) => Promise<void>>(() => Promise.resolve());
  const editRef = useRef<(code: string, items: readonly EditItem[]) => Promise<readonly EditEnd[]>>(() => Promise.resolve([]));
  const rereadRef = useRef<(code: string) => void>(() => undefined);
  /** The rebuild function of each waiting (wanted) value, by its pending entry id. */
  const wantedFns = useRef(new Map<number, NonNullable<EditItem["again"]>>());
  const editReread = useRef<Record<string, ReturnType<typeof setTimeout> | undefined>>({});
  /** How many rereads of a company were asked for since its last save ended (the wait grows), and whether asking with `after` has stopped (a stale answer, or editing no longer allowed). */
  const rereadCount = useRef<Record<string, number>>({});
  const afterOff = useRef<Record<string, boolean>>({});

  const setPending = useCallback((next: PendingWrite[]) => {
    pending.current = next;
    setPendingList(next);
  }, []);

  const store = useCallback((next: Results) => {
    latest.current = next;
    setResults(next);
    const list = dashboardsOfResults(codesRef.current, next);
    if (list.length > 0) setKnown({ key: codesRef.current.join(","), list });
  }, []);

  /** One answer lands: it is applied at once unless a newer read of that company has started. */
  const apply = useCallback(
    (code: string, r0: CompanyResult, seq: number, refresh: boolean) => {
      if (seqs.current[code] !== seq) return;
      // The server could not say whether editing is on right now (`unavailable`): what the page knew is kept (an editor being typed in is never unmounted).
      let r = r0;
      if (r0.status === "ok" && r0.answer.editing.reason === "unavailable") {
        const before = latest.current[code];
        if (before?.status === "ok") r = { status: "ok", answer: { ...r0.answer, editing: before.answer.editing } };
      }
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
      if (r.status === "ok") setRelocked((s) => (s.has(code) ? new Set([...s].filter((c) => c !== code)) : s)); // the server's own word on the window is newer than the lapse seen at a save
      // ... and when no company is left answering, the kept dashboard list goes too.
      if (r.status === "failed" && r.code === "signed_out" && !Object.values(next).some((x) => x?.status === "ok")) setKnown({ key: "", list: [] });
      if (r.status === "ok") {
        setLoading(false);
        setJustRefreshed((was) => (refresh ? was || r.answer.justRefreshed : false));
        // Portal writes: a read that began after the write ended carries it (read numbers). Monday edits: only an answer FETCHED no earlier than the save's end (server time) carries it; an older one (a cached
        // answer of another instance) keeps the overlay and another read is asked for. The first answer that is not an old one lets a waiting value of the same cell go (built from this fresh answer).
        const fetchedMs = Date.parse(r.answer.fetchedAt);
        const retired = new Set<string>();
        let waiting = false;
        const keep = pending.current.filter((p) => {
          if (p.code !== code) return true;
          if (!("sig" in p)) return !(p.settledSeq !== null && seq > p.settledSeq);
          if (p.wanting || p.endedAt === null) return true;
          if (Number.isFinite(fetchedMs) && fetchedMs >= Date.parse(p.endedAt)) {
            if (p.key !== null) retired.add(p.key);
            return false;
          }
          waiting = true;
          return true;
        });
        // Asking with `after` stops when the answer says Monday could not be read (stale: budget, hold, reconnect) or editing is no longer allowed here: the overlay then waits for the normal polling and the cap.
        const until = Date.parse(r.answer.editing.unlockedUntil ?? "");
        // (the answer is the server's newest word on the window: it also clears a lapse seen at a save, above)
        const editable = r.answer.editing.allowed && r.answer.editing.unlocked && (!Number.isFinite(until) || until > Date.now());
        afterOff.current[code] = r.answer.stale !== null || !r.answer.editing.allowed || !r.answer.editing.unlocked;
        const dropped: string[] = [];
        const sends: { code: string; item: EditItem | null; id: number }[] = [];
        const rest = keep.filter((p) => {
          if (!("sig" in p) || !p.wanting || p.key === null || !retired.has(p.key)) return true;
          if (keep.some((q) => "sig" in q && !q.wanting && q.code === code && q.key === p.key)) return true; // another save of the cell is still unconfirmed
          const fn = wantedFns.current.get(p.id);
          wantedFns.current.delete(p.id);
          // A waiting value is sent only while editing is still allowed and unlocked for the company; otherwise it is dropped with the line the page has for a locked or view-only company.
          if (!editable) {
            dropped.push(r.answer.editing.allowed ? "step_up_required" : "not_live");
            return false;
          }
          sends.push({ code, item: fn ? fn(r.answer) : null, id: p.id });
          return false;
        });
        if (rest.length !== pending.current.length) setPending(rest);
        if (r.answer.stale === null) setLastKnown((s0) => (s0.has(code) ? new Set([...s0].filter((c) => c !== code)) : s0));
        for (const x of sends) if (x.item !== null) void editRef.current(x.code, [x.item]);
        if (dropped.length > 0) setSaveError(`Couldn't save to Monday: ${mondayReasonText(dropped[0] as "not_live")}`);
        if (!waiting) rereadCount.current[code] = 0;
        // Another read is asked for only while it can help: not when the answer is stale or editing is no longer allowed here (the normal polling and the 10-minute cap take over).
        if (waiting && !afterOff.current[code] && editReread.current[code] === undefined) {
          const n = rereadCount.current[code] ?? 0;
          rereadCount.current[code] = n + 1;
          editReread.current[code] = setTimeout(() => {
            editReread.current[code] = undefined;
            rereadRef.current(code);
          }, EDIT_REREAD_WAITS_MS[Math.min(n, EDIT_REREAD_WAITS_MS.length - 1)]);
        }
      }
    },
    [store, setPending],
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
          // The end of the newest saved edit of this company that no answer has confirmed yet: the server must not answer from before it (C1).
          const ended = pending.current.flatMap((p) => ("sig" in p && p.code === code && p.endedAt !== null ? [p.endedAt] : []));
          const after = ended.length > 0 && afterOff.current[code] !== true ? ended.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : undefined;
          const r = await fetchSnapshot(code, d, ask, ac.signal, undefined, after);
          if (epoch.current !== my) return null;
          // Without a dashboard asked for, companies answer with their own default: the first answering company's wins.
          if (d === null && dash.current === null && r.status === "ok") {
            dash.current = r.answer.dashboard;
            setChosen(r.answer.dashboard);
          }
          apply(code, r, seq, refresh);
          return r;
        } finally {
          const left = Math.max(0, (flight.get(code) ?? 1) - 1);
          flight.set(code, left);
          // A write was saved while this read ran: this read may carry the old value, so ask again as soon as it is over.
          if (left === 0 && rereadAfter.current.delete(code) && mounted.current) {
            if (rereadTimer.current !== null) clearTimeout(rereadTimer.current);
            rereadTimer.current = setTimeout(() => {
              rereadTimer.current = null;
              if (mounted.current) void runRef.current([code], false);
            }, 0);
          }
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
    rereadAfter.current = new Set();
    // The read numbers start again: a write that was saved before this point is retired by any answer from now on (every read from now on began after it ended).
    if (pending.current.some((p) => p.settledSeq !== null)) setPending(pending.current.map((p) => (p.settledSeq === null ? p : { ...p, settledSeq: 0 })));
    setChosen(asked);
    store({});
    setLoading(true);
    setRefreshing(false);
    setJustRefreshed(false);
    setPaused(false);
    pausedRef.current = false;
    lastActivity.current = Date.now();
    void run(codes, false);
    const live = aborts.current;
    return () => {
      epoch.current += 1;
      for (const a of live) a.abort();
      live.clear();
    };
  }, [asked, codes, run, store, setPending]);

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

  useEffect(() => {
    runRef.current = run;
  }, [run]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (rereadTimer.current !== null) clearTimeout(rereadTimer.current);
      rereadTimer.current = null;
      for (const t of Object.values(editReread.current)) if (t !== undefined) clearTimeout(t);
      editReread.current = {};
    };
  }, []);

  /** Asks for one company's snapshot as soon as no read of it is running (a saved or refused write: the page should show the server's own state). */
  const reread = useCallback(
    (code: string) => {
      if (!mounted.current) return;
      // A failed read is followed by a wait (FAILED_RETRY_MS): the timer reads when it is over, and the pending write stays laid over the answer until then.
      if ((retryAt.current[code] ?? 0) > Date.now()) return;
      if ((inflight.current.get(code) ?? 0) === 0) void run([code], false);
      else rereadAfter.current.add(code);
    },
    [run],
  );

  const write = useCallback(
    (code: string, w: PortalWrite) => {
      const id = (nextWrite.current += 1);
      setPending([...pending.current, { id, code, write: w, at: new Date().toISOString(), settledSeq: null }]);
      setSaveError(null);
      lastActivity.current = Date.now();
      // One company's writes go to the server one after the other (a second one starts when the first has answered, well or not), so the server ends with the last change the person made.
      // A company's writes never wait for another company's.
      const sent = (chains.current[code] ?? Promise.resolve()).then(() => postPortal(code, w));
      chains.current[code] = sent;
      void sent.then((r) => {
        if (!mounted.current) return; // the page is gone: no state to change, no read to ask for
        if (r.ok) {
          // From now on, only a read numbered above the newest one started so far may take the write off the page.
          setPending(pending.current.map((p) => (p.id === id ? { ...p, settledSeq: seqs.current[code] ?? 0 } : p)));
        } else {
          setPending(pending.current.filter((p) => p.id !== id)); // back to what the server has
          if (mounted.current) setSaveError(portalErrorText(w.action, r.reason));
        }
        reread(code);
      });
    },
    [setPending, reread],
  );

  const edit = useCallback(
    (code: string, items: readonly EditItem[]): Promise<readonly EditEnd[]> => {
      if (items.length === 0) return Promise.resolve([]);
      const sigs = items.map((i) => editSignature(code, i.intent));
      const only = items.length === 1 ? (items[0] as EditItem) : null;
      const key = only?.key !== undefined ? `${code}|${only.key}` : null;
      if (only && key !== null) {
        // ONE save of a cell at a time (C2): while the cell's save is in flight, or saved but not yet confirmed by a fresh answer, a newer value is only WANTED: shown at once, the latest one wins, and sent when the
        // first is confirmed, built from the fresh answer (its `before` is Monday's own text, with a new request id).
        const sig = sigs[0] as string;
        const busy = pending.current.filter((p): p is PendingEdit => "sig" in p && p.code === code && p.key === key && !p.wanting);
        if (busy.length > 0) {
          const wantedNow = pending.current.find((p): p is PendingEdit => "sig" in p && p.code === code && p.key === key && p.wanting);
          const current = wantedNow ? wantedNow.sig : (busy[busy.length - 1] as PendingEdit).sig;
          if (current === sig) return Promise.resolve([]); // the same value again (a double click)
          const dropped = wantedNow ? wantedNow.id : -1;
          wantedFns.current.delete(dropped);
          const id = (nextWrite.current += 1);
          if (only.again) wantedFns.current.set(id, only.again);
          setPending([...pending.current.filter((p) => p.id !== dropped), { id, code, edit: only.overlay, at: new Date().toISOString(), settledSeq: null, sig, endedAt: null, endedLocal: null, key, wanting: true }]);
          setSaveError(null);
          lastActivity.current = Date.now();
          return Promise.resolve([]);
        }
      } else if (sigs.some((sg) => pending.current.some((p) => "sig" in p && !p.wanting && p.code === code && p.settledSeq === null && p.sig === sg))) {
        // The same change as one still in flight is the double click: one request, one action.
        return Promise.resolve([]);
      }
      const first = nextWrite.current;
      nextWrite.current += items.length;
      const at = new Date().toISOString();
      const entries: PendingEdit[] = items.map((it, n) => ({ id: first + n + 1, code, edit: it.overlay, at, settledSeq: null, sig: sigs[n] as string, endedAt: null, endedLocal: null, key: n === 0 ? key : null, wanting: false }));
      setPending([...pending.current, ...entries]);
      setSaveError(null);
      lastActivity.current = Date.now();
      const intents = items.map((i) => i.intent);
      const sent = (chains.current[code] ?? Promise.resolve()).then(() => postEdit(code, intents));
      chains.current[code] = sent;
      return sent.then((r): readonly EditEnd[] => {
        const ends = entries.map((_, n) => endOf(r, n));
        if (!mounted.current) return ends;
        const seq = seqs.current[code] ?? 0;
        const mine = new Map(entries.map((e, n) => [e.id, ends[n] as ReturnType<typeof endOf>]));
        // The server's own time when the save ended (the answer's `at`); the browser's only when the answer never came ("not sure").
        const endedAt = r.ok && r.at !== null ? r.at : new Date().toISOString();
        const refusedKeys = new Set(entries.filter((e) => e.key !== null && mine.get(e.id)?.keep === false).map((e) => e.key as string));
        setPending(
          pending.current.flatMap((p) => {
            if ("sig" in p && p.wanting && p.key !== null && refusedKeys.has(p.key)) {
              wantedFns.current.delete(p.id); // the first save was refused: the newer value goes with it
              return [];
            }
            const end = mine.get(p.id);
            if (end === undefined) return [p];
            return end.keep ? [{ ...p, settledSeq: seq, endedAt, endedLocal: Date.now() } as PendingWrite] : [];
          }),
        );
        const text = ends.find((e) => e.text !== null)?.text ?? null;
        if (text !== null) setSaveError(text);
        if (ends.some((e) => e.relock)) setRelocked((s) => new Set([...s, code]));
        rereadCount.current[code] = 0;
        afterOff.current[code] = false;
        // One reread of the company when its last save has ended (a save still in flight asks for it when it ends).
        if (!pending.current.some((p) => p.code === code && p.settledSeq === null && !("sig" in p && p.wanting))) reread(code);
        return ends;
      });
    },
    [setPending, reread],
  );

  useEffect(() => {
    editRef.current = edit;
    rereadRef.current = reread;
  }, [edit, reread]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    setJustRefreshed(false);
    lastActivity.current = Date.now();
    void run(codes, true);
  }, [codes, run]);

  const refreshAllowedAt = useMemo(() => refreshAllowedAtOf(results, 0), [results]);
  const dashboards = known.key === codesKey ? known.list : [];
  // The answers with the pending writes laid over them (the timer above works on the plain answers).
  const overlaid = useMemo(() => overlayWrites(results, pendingList), [results, pendingList]);
  const shown = useMemo(() => {
    // The window ends by itself: the page goes back to "Unlock editing" when `unlockedUntil` passes (the clock moves every 30 s), without waiting for a snapshot.
    let lapsed: string[] = [];
    for (const [code, r] of Object.entries(overlaid)) {
      const until = r?.status === "ok" && r.answer.editing.unlocked ? Date.parse(r.answer.editing.unlockedUntil ?? "") : Number.NaN;
      if (Number.isFinite(until) && until <= now) lapsed = [...lapsed, code];
    }
    if (relocked.size === 0 && lapsed.length === 0) return overlaid;
    const out: Results = { ...overlaid };
    for (const code of [...relocked, ...lapsed]) {
      const r = out[code];
      if (r?.status === "ok") out[code] = { status: "ok", answer: { ...r.answer, editing: { ...r.answer.editing, unlocked: false, unlockedUntil: null } } };
    }
    return out;
  }, [overlaid, relocked, now]);
  // An edit nobody has confirmed 10 minutes after its save ended is dropped: the page shows what Monday last told it, said once in plain words.
  useEffect(() => {
    const old = pending.current.filter((p) => "sig" in p && p.endedLocal !== null && now - p.endedLocal > OVERLAY_MAX_MS);
    if (old.length === 0) return;
    const gone = new Set(old.map((p) => p.id));
    const codesGone = new Set(old.map((p) => p.code));
    for (const p of old) wantedFns.current.delete(p.id);
    setPending(pending.current.filter((p) => !gone.has(p.id) && !("sig" in p && p.wanting && codesGone.has(p.code))));
    setLastKnown((s0) => new Set([...s0, ...codesGone]));
  }, [now, setPending]);
  const saving = pendingList.some((p) => p.settledSeq === null);
  const savingMonday = pendingList.some((p) => "sig" in p && p.settledSeq === null);
  const dismissSaveError = useCallback(() => setSaveError(null), []);
  return { results: shown, chosen, loading, refreshing, paused, justRefreshed, refresh, now, dashboards, refreshAllowedAt, write, saving, saveError, dismissSaveError, edit, savingMonday, notice: setSaveError, lastKnown };
}
