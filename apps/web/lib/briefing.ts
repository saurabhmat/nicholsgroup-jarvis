// Home briefing sections from synced metadata (T-231a, T-231b): Coverage, today's calendar, the 7-day look-ahead. No AI
// here. Read-only SQL through the signed-in user's lane client: core.briefing_coverage (definer, answers only for the
// caller's own_mail view, own accounts only) and core.briefing_events (invoker, RLS on cal.event_index). Times are rendered in the
// viewer's zone (the `tz` cookie set by the browser; America/New_York when absent or invalid).
import { laneConfigSchema, type LaneConfig } from "@nichols/core/lane-config";
import type { LaneClient } from "@nichols/core/lane-router";
import { briefingLatestRow, coverageRows, laneConfigRow } from "./lane-reads";
import { briefingRunStateFrom, type BriefingRunStateView } from "./briefing-runs";
import {
  analyzeDay,
  domainOf,
  FAILURE_CODES,
  type FailureCode,
  BUSINESS_TZ,
  coverageLine,
  dayWindow,
  localDate,
  notableAhead,
  summarizeAhead,
  PUBLIC_MAIL_DOMAINS,
  splitByDay,
  parseCoverageRows,
  parseEvents,
  toCoverage,
  validTimeZone,
  needsSourceLabels,
  sourceTags,
  type SourceTag,
  type CoverageItem,
  parseThreads,
  rankAttention,
  dropNoReplyItems,
  moneyThreads,
  type AttentionRules,
  type BriefContent,
  type BriefRef,
  type AttentionThread,
  type MoneyThread,
  type DayEvent,
  type NotableEvent,
  AWAITING,
} from "@nichols/briefing/domain";

const DAY_MS = 86_400_000;

export type BriefingConfig = LaneConfig["briefing"];

export type CalendarSection = { access: true; today: DayEvent[]; ahead: NotableEvent[]; /** Names we already hold for exact addresses (display names in the lane's mail index), used when an event has none (T-240). */ knownNames?: Record<string, string>; /** All meetings in the next 7 days (not only the notable ones), for the header summary. */ aheadSummary?: { meetings: number; clashes: number }; owners: string[]; /** T-261: provider and account per calendar connection; present only when the viewer has a non-Google connection (a Google-only viewer sees no label). */ sourceOf?: Record<string, SourceTag> } | { access: false; unavailable?: true };

/** "Needs your attention" + Money from mail metadata; `access: false` when the caller may not read the lane's mail. */
export type MailSection =
  | { access: true; attention: AttentionThread[]; more: number; /** T-243: every fresh qualifying thread in rank order (attention is its first 5); Home re-cuts it after the summary's "no reply needed" items are removed. Absent: attention is all there is. */ fresh?: AttentionThread[]; /** T-240: qualifying threads older than the fresh window, newest first (Home shows the count; Inbox ?view=waiting lists them). */ stillWaiting: AttentionThread[]; money: MoneyThread[]; mailboxOf: Record<string, string>; /** T-260: provider and account per mail connection; present only when the viewer has a non-Google connection (a Google-only viewer sees no label). */ sourceOf?: Record<string, SourceTag> }
  | { access: false; unavailable?: true };

export type BriefingView = {
  viewerTz: string;
  mail: MailSection;
  coverage: CoverageItem[];
  coverageLine: string;
  calendar: CalendarSection;
  config: BriefingConfig;
  mailboxes: string[];
  unavailable?: true;
};

/** The viewer's zone from the cookie value, or the business zone. */
export const viewerZone = (cookie: string | undefined): string => validTimeZone(cookie) ?? BUSINESS_TZ;

/** The lane's briefing settings and mailboxes from a lane_config row; invalid or missing parts fall back to defaults. */
export function briefingConfigFrom(config: unknown): { briefing: BriefingConfig; mailboxes: string[]; prioritySenders: string[] } {
  const c = (typeof config === "object" && config !== null ? config : {}) as Record<string, unknown>;
  const b = laneConfigSchema.shape.briefing.safeParse(c.briefing ?? {});
  const m = laneConfigSchema.shape.mailboxes.safeParse(c.mailboxes ?? []);
  const p = laneConfigSchema.shape.priority_senders.safeParse(c.priority_senders ?? []);
  return { briefing: b.success ? b.data : laneConfigSchema.shape.briefing.parse({}), mailboxes: m.success ? m.data.map((x) => x.toLowerCase()) : [], prioritySenders: p.success ? p.data : [] };
}

type Db = Pick<LaneClient, "schema">;

/** The events window: the viewer's day plus 7 days, never more than the SQL cap of 8 x 24 h (a 25-hour DST day included). */
export function eventsWindow(from: Date, to: Date): { from: Date; to: Date } {
  return { from, to: new Date(Math.min(to.getTime() + 7 * DAY_MS, from.getTime() + 8 * DAY_MS)) };
}

/** The lane's own mail domains (T-240): the domains of its mailboxes and connected accounts, public mail providers left out. Derived, never configured. */
export function ownMailDomains(owners: Iterable<string>): string[] {
  return [...new Set([...owners].map(domainOf).filter((d) => d !== "" && !PUBLIC_MAIL_DOMAINS.has(d)))];
}

/**
 * Display names the mail index holds for exact sender addresses (never an address as a name), for attendees whose event has no name.
 * Only from mail that PASSED sender authentication (T-240 security review M2: a forged From must not rename a real attendee); the
 * newest such row wins. UI only: these names are never put into the AI facts (review M1).
 */
export function knownNamesFrom(rows: readonly { fromAddress: string | null; fromName: string | null; isAuthPass?: boolean }[]): Record<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    if (r.isAuthPass !== true || !r.fromAddress) continue;
    const key = r.fromAddress.toLowerCase();
    const name = r.fromName?.trim().replace(/\s+/g, " ");
    if (name && !name.includes("@") && name.length <= 100 && !out.has(key)) out.set(key, name);
  }
  return Object.fromEntries(out);
}

/** Owner domains count as internal, except public mail providers (gmail.com says nothing about who is a colleague). */
export function internalDomains(configured: readonly string[], owners: Iterable<string>): Set<string> {
  const own = [...owners].map(domainOf).filter((d) => d !== "" && !PUBLIC_MAIL_DOMAINS.has(d));
  return new Set([...configured, ...own]);
}

/**
 * Loads Coverage + calendar for one lane, for one person's own mailboxes (T-247). Throws only when Coverage itself cannot be read (Home then says
 * "unavailable", never an empty day); an events error keeps Coverage and marks the calendar unavailable.
 */
export async function loadBriefing(client: Db, laneId: string, now: Date, viewerTz: string, ownerUserId?: string): Promise<BriefingView> {
  const core = client.schema("core");
  const { from, to } = dayWindow(now, viewerTz);
  const win = eventsWindow(from, to);
  // T-276: the config row and (for the caller's own mail) Coverage are shared with the rest of the render. A job that names an owner reads Coverage directly.
  const cfg = await laneConfigRow(client, laneId);
  if (cfg.error) console.error("[home] briefing config unavailable: defaults used", { laneId });
  // A role that may not read the config still gets the defaults (the config read is optional).
  const { briefing, mailboxes, prioritySenders } = briefingConfigFrom(cfg.error ? null : cfg.data?.config);
  const [cov, events, threads] = await Promise.all([
    // T-247: `ownerUserId` names whose mailboxes to read. The three functions use it ONLY for the job client (service_role); a signed-in
    // caller always gets their own mail whatever is passed, so the owner's own run can pass it too.
    ownerUserId ? core.rpc("briefing_coverage", { p_lane: laneId, p_owner: ownerUserId }) : coverageRows(client, laneId),
    core.rpc("briefing_events", { p_lane: laneId, p_from: win.from.toISOString(), p_to: win.to.toISOString(), ...(ownerUserId ? { p_owner: ownerUserId } : {}) }),
    core.rpc("briefing_threads", { p_lane: laneId, p_since: new Date(now.getTime() - briefing.attention_days * DAY_MS).toISOString(), ...(ownerUserId ? { p_owner: ownerUserId } : {}) }),
  ]);
  if (cov.error) throw new Error("briefing data unavailable: coverage");
  if (events.error) console.error("[home] briefing events unavailable", { laneId });
  if (threads.error) console.error("[home] briefing threads unavailable", { laneId });
  const rows = parseCoverageRows(cov.data);
  const coverage = toCoverage(rows, now, briefing.coverage_stale_minutes);
  // Any row, including the "nothing set up" marker, means the caller holds that stream's view.
  const calendarAccess = rows.some((c) => c.stream === "calendar");
  const mailAccess = rows.some((c) => c.stream === "mail");
  const owners = new Set([...mailboxes, ...coverage.map((c) => c.account.toLowerCase())].filter((o) => o !== ""));
  const internal = internalDomains(briefing.internal_domains, owners);
  // T-260/T-261 (D-57): Google and Microsoft rows are shown together, each with its own connection's provider and account. Only when the viewer has a
  // non-Google connection; otherwise nothing is added and the sections are exactly what they were.
  const labelled = needsSourceLabels(coverage.map((c) => c.provider));
  let calendar: CalendarSection = { access: false };
  if (calendarAccess && events.error) calendar = { access: false, unavailable: true };
  else if (calendarAccess) {
    const knownNames = knownNamesFrom(threads.error ? [] : parseThreads(threads.data));
    const split = splitByDay(parseEvents(events.data), from, to, localDate(from, viewerTz), 7);
    calendar = { access: true, knownNames, today: analyzeDay(split.today, owners, internal), // No knownNames here: `ahead` feeds the AI facts, and mail display names are sender-written and may be outside the lane's AI policy.
    ahead: notableAhead(split.later, owners, internal, 8), aheadSummary: summarizeAhead(split.later, owners), owners: [...owners], ...(labelled ? { sourceOf: sourceTags(coverage, "calendar") } : {}) };
  }
  let mail: MailSection = { access: false };
  if (mailAccess && threads.error) mail = { access: false, unavailable: true };
  else if (mailAccess) {
    const rows = parseThreads(threads.data);
    const rules: AttentionRules = { prioritySenders, freshHours: briefing.attention.fresh_hours, deadlineSubjects: briefing.deadline_subjects, ownDomains: ownMailDomains(owners), securitySubjects: briefing.security_subjects, securitySenders: briefing.security_senders, exclusions: briefing.exclusions, money: briefing.money };
    const ranked = rankAttention(rows, rules, now);
    const mailboxOf = Object.fromEntries(coverage.filter((c) => c.connectionId && c.stream === "mail").map((c) => [c.connectionId as string, c.account]));
    mail = { access: true, attention: ranked.top, more: ranked.more, fresh: ranked.fresh, stillWaiting: ranked.stillWaiting, money: moneyThreads(rows, rules), mailboxOf, ...(labelled ? { sourceOf: sourceTags(coverage, "mail") } : {}) };
  }
  return { viewerTz, coverage, coverageLine: coverageLine(coverage, mailAccess || calendarAccess), calendar, mail, config: briefing, mailboxes };
}

/**
 * T-243: Home's mail section after the AI summary's "no reply needed" items are removed (the next fresh item the RULES ranked moves up).
 * The summary can only remove: the result is a subset of what the rules ranked, never a new item. No summary, or none with the field: unchanged.
 */
export function withSummaryApplied(mail: MailSection, saved: SavedBriefingView | null): MailSection {
  if (!mail.access || !saved || saved.status === "failed") return mail;
  const { top, more, removed, kept } = dropNoReplyItems(mail.fresh ?? mail.attention, saved);
  if (removed === 0) return mail;
  return { ...mail, attention: top, more, fresh: kept };
}

/** Home's briefing view; an outage gives `unavailable` (with a Coverage line that says so), never an empty day. */
export async function briefingFor(client: Db, laneId: string, now: Date, viewerTz: string, load = loadBriefing): Promise<BriefingView> {
  try {
    return await load(client, laneId, now, viewerTz);
  } catch (e) {
    console.error("[home] briefing unavailable", { laneId, error: e instanceof Error ? e.name : typeof e });
    return {
      viewerTz,
      coverage: [],
      coverageLine: "Coverage: could not be checked right now. Reload in a minute.",
      calendar: { access: false },
      mail: { access: false, unavailable: true },
      config: laneConfigSchema.shape.briefing.parse({}),
      mailboxes: [],
      unavailable: true,
    };
  }
}

// ---------------------------------------------------------------------------------------------------------- AI briefing (T-231c)

export type SavedBriefingView = {
  id: string;
  status: "ready" | "partial" | "failed";
  trigger: string;
  preparedAt: string;
  windowFrom: string;
  windowTo: string;
  content: BriefContent;
  refs: BriefRef[];
  /** Newest failed attempt after this briefing (Home says so); null when none. */
  lastFailedAt: string | null;
  /** Newest attempt of any kind (the owner save cooldown). */
  lastRunAt: string | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * Parses core.briefing_latest's row (stored content was checked when it was written; parsed again defensively). The row
 * is the newest non-failed briefing; when every attempt failed its id is null and this returns a "failed" view at the
 * newest failed attempt.
 */
export function parseSavedBriefing(data: unknown): SavedBriefingView | null {
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row) return null;
  const lastFailedAt = typeof row.last_failed_at === "string" ? row.last_failed_at : null;
  const lastRunAt = typeof row.last_run_at === "string" ? row.last_run_at : null;
  if (row.id === null && lastFailedAt) {
    return {
      id: "",
      status: "failed",
      trigger: "manual",
      preparedAt: lastFailedAt,
      windowFrom: lastFailedAt,
      windowTo: lastFailedAt,
      refs: [],
      content: { lines: [], attention: [], deadlines: [], priorities: [], replies: [], moreReplies: [], notes: [] },
      lastFailedAt,
      lastRunAt,
    };
  }
  if (typeof row.id !== "string" || typeof row.prepared_at !== "string") return null;
  const status = row.status === "ready" || row.status === "partial" || row.status === "failed" ? row.status : "failed";
  const c = (typeof row.content === "object" && row.content !== null ? row.content : {}) as Record<string, unknown>;
  const list = <T,>(v: unknown, f: (x: Record<string, unknown>) => T | null): T[] =>
    Array.isArray(v) ? v.flatMap((x) => (typeof x === "object" && x !== null ? [f(x as Record<string, unknown>)].filter((y): y is T => y !== null) : [])) : [];
  const s = (v: unknown) => (typeof v === "string" ? v : null);
  const refs = list(row.source_refs, (r) =>
    typeof r.ref === "string" && typeof r.connectionId === "string" && typeof r.messageId === "string"
      ? ({
          ref: r.ref,
          connectionId: r.connectionId,
          messageId: r.messageId,
          threadKey: s(r.threadKey) ?? "",
          mailbox: s(r.mailbox),
          fromAddress: s(r.fromAddress),
          fromName: s(r.fromName),
          subject: s(r.subject),
          receivedAt: s(r.receivedAt) ?? "",
          sourceUrl: typeof r.sourceUrl === "string" && r.sourceUrl.startsWith("https://") ? r.sourceUrl : null,
          reason: s(r.reason) ?? "",
          kind: s(r.kind) ?? "",
        } satisfies BriefRef)
      : null,
  );
  return {
    id: row.id,
    status,
    trigger: s(row.trigger) ?? "manual",
    preparedAt: row.prepared_at,
    windowFrom: s(row.window_from) ?? row.prepared_at,
    windowTo: s(row.window_to) ?? row.prepared_at,
    lastFailedAt,
    lastRunAt,
    refs,
    content: {
      lines: strs(c.lines),
      attention: list(c.attention, (a) => (typeof a.ref === "string" ? { ref: a.ref, what: s(a.what) ?? "", why: s(a.why) ?? "", next: s(a.next) ?? "", ...(typeof a.needsReply === "boolean" ? { needsReply: a.needsReply } : {}) } : null)),
      deadlines: list(c.deadlines, (d) => (typeof d.text === "string" ? { ref: s(d.ref), text: d.text, due: s(d.due) } : null)),
      priorities: list(c.priorities, (p) => (typeof p.text === "string" ? { text: p.text, reason: s(p.reason) ?? "", refs: strs(p.refs) } : null)),
      replies: list(c.replies, (r) =>
        typeof r.ref === "string" && typeof r.text === "string"
          ? {
              ref: r.ref,
              status: r.status === "ready" ? ("ready" as const) : ("awaiting_input" as const),
              context: s(r.context) ?? "",
              // Rows saved before T-231d's review kept the placeholder as text: Home shows "No text yet" instead.
              text: r.text === AWAITING ? "" : r.text,
              proposalId: typeof r.proposalId === "string" && UUID_RE.test(r.proposalId) ? r.proposalId : null,
            }
          : null,
      ),
      moreReplies: strs(c.moreReplies),
      notes: strs(c.notes),
    },
  };
}

/**
 * Why the caller's newest briefing attempt failed: a fixed code from the stored "fail:<code>" note (core.briefing_last_failure),
 * or null when the newest attempt did not fail, predates codes or the lookup failed. Never raw text.
 */
export async function lastFailureReason(client: Db, laneId: string): Promise<FailureCode | null> {
  try {
    const { data, error } = await client.schema("core").rpc("briefing_last_failure", { p_lane: laneId });
    if (error || !Array.isArray(data)) return null;
    const reason = (data[0] as { reason?: unknown } | undefined)?.reason;
    return typeof reason === "string" && (FAILURE_CODES as readonly string[]).includes(reason) ? (reason as FailureCode) : null;
  } catch {
    return null;
  }
}

/** The caller's latest prepared briefing (null when none, or on error: Home then shows the rule-based sections only). */
export async function latestBriefing(client: Db, laneId: string): Promise<SavedBriefingView | null> {
  try {
    const { data, error } = await briefingLatestRow(client, laneId); // shared per request with the combined summary's eligibility (T-323)
    if (error) return null;
    return parseSavedBriefing(data);
  } catch {
    return null;
  }
}

/** The owner's run state for the card (null for anyone else or on error: no controls). */
export async function loadRunState(client: Db, laneId: string): Promise<BriefingRunStateView | null> {
  try {
    const [state, newer] = await Promise.all([
      client.schema("core").rpc("briefing_run_state", { p_lane: laneId }),
      // T-270: a failed or missing read counts as "not newer": the 3-hour rule alone then applies, as before.
      Promise.resolve(client.schema("core").rpc("briefing_sources_newer", { p_lane: laneId })).then((r) => r.data === true, () => false),
    ]);
    const view = state.error ? null : briefingRunStateFrom(state.data);
    return view === null ? null : { ...view, sourcesNewer: newer };
  } catch {
    return null;
  }
}
