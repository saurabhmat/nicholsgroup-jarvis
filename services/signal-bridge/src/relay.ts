// The relay's logic behind the signed endpoints (spec 6.1 to 6.4). Each method gets the company code the signature proved
// (`lane`) and the already-parsed body; none of them answers with signal-cli's own text, a number, an account id or a group id.
import { randomUUID } from "node:crypto";
import {
  DEVICE_NAME,
  LIMITS,
  aciSchema,
  connectionOnlyRequestSchema,
  groupIdSchema,
  linkStartRequestSchema,
  linkStatusRequestSchema,
  sendRequestSchema,
  sentLookupRequestSchema,
  type HealthAnswer,
  type RelayErrorCode,
  type SendAnswer,
} from "@nichols/signal-wire";
import { AccountMap, type AccountEntry } from "./accounts";
import type { Scheduler } from "./clock";
import { CliClient, CliError } from "./cli-client";
import type { Logger } from "./log";
import { SendRecords, type SendRecord } from "./send-records";

export const RELAY_VERSION = "0.1.0";
export const LINK_VALID_MS = 180_000;
const LINK_FINISH_GRACE_MS = 15_000;
const ATTEMPT_KEEP_MS = 600_000;
const MAX_WAITING_ATTEMPTS = 20;
export const SEND_GAP_MS = 2_000;
export const SEND_PER_HOUR = 60;
const RECHECK_GAP_MS = 10_000;

export class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: RelayErrorCode,
  ) {
    super(code);
    this.name = "RelayError";
  }
}

/** The seams T-391 fills: the queue's numbers and the time of the last event, and where an `unlinked` event goes. */
export type RelaySeams = {
  queueStats?: (lane: string) => { pending: number; oldest_at: string | null; dropped_total: number };
  lastEventAt?: (connectionId: string) => string | null;
  onUnlinked?: (e: { connection_id: string; lane: string; at: string }) => void | Promise<void>;
  /** a new account was linked and stored: the event stream must be opened again to carry it (`EventStream.reopen`) */
  onLinked?: () => void;
};

export type RelayOptions = {
  accounts: AccountMap;
  records: SendRecords;
  cli: CliClient;
  clock: Scheduler;
  log: Logger;
  seams?: RelaySeams;
  /** the release date written next to the pinned version (spec 14); "1970-01-01" (too old: fails safe) when unknown */
  releasedOn: () => string;
  /** the relay's own lock state (spec 4.5) */
  instanceOk: () => boolean;
};

type Attempt = {
  id: string;
  connection_id: string;
  lane: string;
  expiresAt: number;
  state: "waiting" | "linked" | "expired" | "failed";
  aci?: string;
  hint?: string;
  createdAt: number;
};

const ISO = (ms: number): string => new Date(ms).toISOString();
const cut = (s: string): string => (s.length > LIMITS.nameMax ? s.slice(0, LIMITS.nameMax) : s);

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new RelayError(400, "bad_request");
  return r.data;
}

export class Relay {
  private readonly attempts = new Map<string, Attempt>();
  private readonly sendTimes = new Map<string, number[]>();
  private readonly inFlightSends = new Set<string>();
  private refreshing: Promise<void> | null = null;
  private lastRefreshAt = 0;
  /** null until the first `listAccounts` answer; false when the last one failed */
  private listOk: boolean | null = null;
  private cachedVersion = "unknown";
  /** `finishLink` calls still waiting for the phone or still storing their account: no orphan is removed meanwhile */
  private finishing = 0;

  constructor(private readonly o: RelayOptions) {}

  // ---- who owns a connection (spec 4.3: a request of company A naming a connection of company B is refused first) ----

  private entryFor(lane: string, connectionId: string): AccountEntry {
    const e = this.o.accounts.get(connectionId);
    if (e === undefined) {
      const a = this.attempts.get(this.attemptOf(connectionId) ?? "");
      if (a !== undefined && a.lane !== lane) throw new RelayError(403, "wrong_lane");
      throw new RelayError(404, "unknown_connection");
    }
    if (e.lane !== lane) throw new RelayError(403, "wrong_lane");
    return e;
  }

  private attemptOf(connectionId: string): string | undefined {
    for (const a of this.attempts.values()) if (a.connection_id === connectionId) return a.id;
    return undefined;
  }

  // ---- link (6.1) ----

  async linkStart(lane: string, raw: unknown): Promise<{ attempt_id: string; link_uri: string; expires_at: string }> {
    const req = parse(linkStartRequestSchema, raw);
    if (req.device_name !== DEVICE_NAME) throw new RelayError(400, "bad_request");
    this.pruneAttempts();
    const owner = this.o.accounts.get(req.connection_id);
    if (owner !== undefined) throw new RelayError(owner.lane === lane ? 400 : 403, owner.lane === lane ? "bad_request" : "wrong_lane");
    for (const a of this.attempts.values()) {
      if (a.connection_id !== req.connection_id) continue;
      if (a.lane !== lane) throw new RelayError(403, "wrong_lane");
      if (a.state === "waiting") throw new RelayError(409, "busy");
    }
    if ([...this.attempts.values()].filter((a) => a.state === "waiting").length >= MAX_WAITING_ATTEMPTS) throw new RelayError(409, "busy");

    let uri: string;
    try {
      const result = (await this.o.cli.rpc("startLink", {})) as { deviceLinkUri?: unknown } | null;
      const u = result?.deviceLinkUri;
      if (typeof u !== "string" || !u.startsWith("sgnl://linkdevice?") || u.length > LIMITS.linkUriMax) throw new CliError("malformed", true);
      uri = u;
    } catch {
      this.o.log.warn("link_start_failed", { lane, connection_id: req.connection_id });
      throw new RelayError(503, "unavailable");
    }
    const now = this.o.clock.now();
    const attempt: Attempt = { id: randomUUID(), connection_id: req.connection_id, lane, expiresAt: now + LINK_VALID_MS, state: "waiting", createdAt: now };
    this.attempts.set(attempt.id, attempt);
    void this.finishLink(attempt, uri);
    this.o.log.info("link_started", { lane, connection_id: req.connection_id });
    return { attempt_id: attempt.id, link_uri: uri, expires_at: ISO(attempt.expiresAt) };
  }

  private async finishLink(attempt: Attempt, uri: string): Promise<void> {
    this.finishing += 1;
    try {
      await this.finishLinkInner(attempt, uri);
    } finally {
      this.finishing -= 1;
    }
  }

  private async finishLinkInner(attempt: Attempt, uri: string): Promise<void> {
    let number: string | null = null;
    let aci: string | null = null;
    try {
      const r = (await this.o.cli.rpc("finishLink", { deviceLinkUri: uri, deviceName: DEVICE_NAME }, LINK_VALID_MS + LINK_FINISH_GRACE_MS)) as { number?: unknown; aci?: unknown } | null;
      const parsedAci = aciSchema.safeParse(typeof r?.aci === "string" ? r.aci.toLowerCase() : undefined);
      if (!parsedAci.success) throw new CliError("malformed", true);
      aci = parsedAci.data;
      number = typeof r?.number === "string" && /^\+[0-9]{5,20}$/.test(r.number) ? r.number : null;
    } catch {
      if (attempt.state === "waiting") attempt.state = this.o.clock.now() >= attempt.expiresAt ? "expired" : "failed";
      this.o.log.info("link_not_finished", { lane: attempt.lane, connection_id: attempt.connection_id, state: attempt.state });
      return;
    }
    const entry: AccountEntry = { lane: attempt.lane, account: number ?? aci, aci, number, linked_at: ISO(this.o.clock.now()), unlinked_at: null };
    if (attempt.state !== "waiting" || this.o.clock.now() >= attempt.expiresAt) {
      // linked after the portal gave up on the code: take the account out of signal-cli again (local data only)
      attempt.state = "expired";
      await this.removeLocal(entry.account);
      this.o.log.warn("link_late_removed", { lane: attempt.lane, connection_id: attempt.connection_id });
      return;
    }
    if (this.o.accounts.findByAci(aci) !== undefined) {
      attempt.state = "failed"; // the same Signal account is already linked here: nothing is stored, the existing link is left alone
      this.o.log.warn("link_duplicate_account", { lane: attempt.lane, connection_id: attempt.connection_id });
      return;
    }
    this.o.accounts.set(attempt.connection_id, entry);
    attempt.state = "linked";
    attempt.aci = aci;
    if (number !== null) attempt.hint = number.slice(-2);
    this.o.log.info("link_finished", { lane: attempt.lane, connection_id: attempt.connection_id });
    try {
      this.o.seams?.onLinked?.();
    } catch {
      /* a hook must not undo a finished link */
    }
  }

  private async removeLocal(account: string): Promise<boolean> {
    try {
      await this.o.cli.rpc("deleteLocalAccountData", { account, ignoreRegistered: true });
      return true;
    } catch {
      return false;
    }
  }

  linkStatus(lane: string, raw: unknown): { state: "waiting" | "linked" | "expired" | "failed"; aci?: string; number_hint?: string } {
    const req = parse(linkStatusRequestSchema, raw);
    const a = this.attempts.get(req.attempt_id);
    if (a === undefined) {
      const owner = this.o.accounts.get(req.connection_id);
      if (owner !== undefined && owner.lane !== lane) throw new RelayError(403, "wrong_lane");
      return { state: "expired" }; // an attempt the relay no longer knows (it restarted, or it is old)
    }
    if (a.lane !== lane || a.connection_id !== req.connection_id) throw new RelayError(403, "wrong_lane");
    if (a.state === "waiting" && this.o.clock.now() >= a.expiresAt) a.state = "expired";
    if (a.state === "linked") return { state: "linked", ...(a.aci ? { aci: a.aci } : {}), ...(a.hint ? { number_hint: a.hint } : {}) };
    return { state: a.state };
  }

  private pruneAttempts(): void {
    const now = this.o.clock.now();
    for (const [id, a] of this.attempts) if (a.state !== "waiting" && now - a.createdAt > ATTEMPT_KEEP_MS) this.attempts.delete(id);
  }

  // ---- send once (6.4) ----

  private admit(connectionId: string): boolean {
    const now = this.o.clock.now();
    const times = (this.sendTimes.get(connectionId) ?? []).filter((t) => now - t < 3_600_000);
    const last = times[times.length - 1];
    if (times.length >= SEND_PER_HOUR || (last !== undefined && now - last < SEND_GAP_MS)) {
      this.sendTimes.set(connectionId, times);
      return false;
    }
    times.push(now);
    this.sendTimes.set(connectionId, times);
    return true;
  }

  async send(lane: string, raw: unknown): Promise<SendAnswer> {
    const req = parse(sendRequestSchema, raw);
    const entry = this.entryFor(lane, req.connection_id);
    const existing = this.o.records.get(req.action_id);
    if (existing !== undefined) return this.answerForExisting(lane, req.connection_id, existing);
    if (this.inFlightSends.has(req.action_id)) throw new RelayError(409, "busy");
    if (entry.unlinked_at !== null) return { state: "refused", code: "unlinked" };
    if (!this.admit(req.connection_id)) return { state: "refused", code: "rate_limited" };

    this.inFlightSends.add(req.action_id);
    try {
      // the record first: a crash after this line and before the call answers `unknown`, never a second send
      const record: SendRecord = { action_id: req.action_id, connection_id: req.connection_id, lane, state: "sending", created_at: this.o.clock.now() };
      try {
        this.o.records.put(record);
      } catch {
        this.o.log.error("send_record_write_failed", { lane, connection_id: req.connection_id });
        return { state: "refused", code: "unavailable" }; // nothing was sent
      }
      const params: Record<string, unknown> =
        req.to.kind === "direct" ? { account: entry.account, recipient: [req.to.aci], message: req.text } : { account: entry.account, groupId: req.to.group_id, message: req.text };
      let result: unknown;
      try {
        result = await this.o.cli.rpc("send", params);
      } catch (e) {
        const err = e instanceof CliError ? e : new CliError("malformed", true);
        if (err.code === "refused" || (!err.maybeDelivered && err.code === "unreachable")) {
          this.o.records.put({ ...record, state: "failed" });
          return { state: "refused", code: "unavailable" };
        }
        if (err.code === "rpc") {
          this.o.records.put({ ...record, state: "failed" });
          await this.refreshAccounts(true);
          const now = this.o.accounts.get(req.connection_id);
          return { state: "refused", code: now?.unlinked_at ? "unlinked" : "unavailable" };
        }
        this.o.records.put({ ...record, state: "unknown" }); // timeout or a broken answer: it may have gone out
        this.o.log.warn("send_outcome_unknown", { lane, connection_id: req.connection_id, code: err.code });
        throw new RelayError(504, "unavailable");
      }
      const parsed = this.parseSendResult(result);
      if (parsed === null) {
        this.o.records.put({ ...record, state: "unknown" });
        this.o.log.warn("send_outcome_unknown", { lane, connection_id: req.connection_id, code: "malformed" });
        throw new RelayError(502, "unavailable");
      }
      this.o.records.put({ ...record, state: "sent", timestamp: parsed.timestamp, results: parsed.types });
      this.o.log.info("sent", { lane, connection_id: req.connection_id, recipients: parsed.types.length });
      return { state: "sent", timestamp: parsed.timestamp, results: parsed.types.map((type) => ({ type })) };
    } finally {
      this.inFlightSends.delete(req.action_id);
    }
  }

  private answerForExisting(lane: string, connectionId: string, r: SendRecord): SendAnswer {
    if (r.lane !== lane) throw new RelayError(403, "wrong_lane");
    if (r.connection_id !== connectionId) throw new RelayError(400, "bad_request");
    if (r.state === "sent") return { state: "already_sent", timestamp: r.timestamp ?? 0, results: (r.results ?? []).map((type) => ({ type })) as never };
    if (r.state === "failed") return { state: "refused", code: "unavailable" };
    throw new RelayError(409, "busy"); // sending or unknown: never a second send
  }

  private parseSendResult(result: unknown): { timestamp: number; types: ("SUCCESS" | "NETWORK_FAILURE" | "UNREGISTERED_FAILURE" | "IDENTITY_FAILURE" | "RATE_LIMIT_FAILURE" | "INVALID_PRE_KEY_FAILURE")[] } | null {
    if (typeof result !== "object" || result === null) return null;
    const o = result as Record<string, unknown>;
    const ts = o["timestamp"];
    if (typeof ts !== "number" || !Number.isSafeInteger(ts) || ts <= 0) return null;
    const list = o["results"] === undefined ? [] : o["results"];
    if (!Array.isArray(list)) return null;
    const allowed = ["SUCCESS", "NETWORK_FAILURE", "UNREGISTERED_FAILURE", "IDENTITY_FAILURE", "RATE_LIMIT_FAILURE", "INVALID_PRE_KEY_FAILURE"] as const;
    const types: (typeof allowed)[number][] = [];
    for (const item of list.slice(0, 1_000)) {
      const t = typeof item === "object" && item !== null ? (item as Record<string, unknown>)["type"] : undefined;
      const hit = allowed.find((a) => a === t);
      if (hit === undefined) return null;
      types.push(hit);
    }
    return { timestamp: ts, types };
  }

  sentLookup(lane: string, raw: unknown): { state: "sent"; timestamp: number; results: { type: never }[] } | { state: "not_sent" } | { state: "unknown" } {
    const req = parse(sentLookupRequestSchema, raw);
    const r = this.o.records.get(req.action_id);
    if (r === undefined) {
      const owner = this.o.accounts.get(req.connection_id);
      if (owner !== undefined && owner.lane !== lane) throw new RelayError(403, "wrong_lane");
      return owner === undefined ? { state: "unknown" } : { state: "not_sent" };
    }
    if (r.lane !== lane) throw new RelayError(403, "wrong_lane");
    if (r.connection_id !== req.connection_id) throw new RelayError(400, "bad_request");
    if (r.state === "sent") return { state: "sent", timestamp: r.timestamp ?? 0, results: (r.results ?? []).map((type) => ({ type })) as never };
    if (r.state === "failed") return { state: "not_sent" };
    return { state: "unknown" };
  }

  // ---- contacts and groups (6.1) ----

  async contacts(lane: string, raw: unknown): Promise<{ aci: string; name: string | null }[]> {
    const req = parse(connectionOnlyRequestSchema, raw);
    const entry = this.entryFor(lane, req.connection_id);
    const list = await this.readList(entry, "listContacts");
    const seen = new Set<string>();
    const out: { aci: string; name: string | null }[] = [];
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const c = item as Record<string, unknown>;
      const aci = aciSchema.safeParse(typeof c["uuid"] === "string" ? c["uuid"].toLowerCase() : undefined);
      if (!aci.success || seen.has(aci.data) || c["unregistered"] === true || c["isBlocked"] === true) continue;
      seen.add(aci.data);
      const given = typeof c["givenName"] === "string" ? c["givenName"] : "";
      const family = typeof c["familyName"] === "string" ? c["familyName"] : "";
      const name = [c["name"], c["nickName"], `${given} ${family}`].find((n): n is string => typeof n === "string" && n.trim() !== "");
      out.push({ aci: aci.data, name: name === undefined ? null : cut(name.trim()) });
    }
    out.sort((a, b) => (a.name ?? "￿").localeCompare(b.name ?? "￿"));
    return out.slice(0, LIMITS.contactsMax);
  }

  async groups(lane: string, raw: unknown): Promise<{ group_id: string; name: string | null; member_count: number }[]> {
    const req = parse(connectionOnlyRequestSchema, raw);
    const entry = this.entryFor(lane, req.connection_id);
    const list = await this.readList(entry, "listGroups");
    const out: { group_id: string; name: string | null; member_count: number }[] = [];
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const g = item as Record<string, unknown>;
      const id = groupIdSchema.safeParse(g["id"]);
      if (!id.success || g["isMember"] === false || g["isBlocked"] === true || g["isTerminated"] === true) continue;
      const members = Array.isArray(g["members"]) ? g["members"].length : 0; // the manual shows strings, the source objects: both are counted
      out.push({ group_id: id.data, name: typeof g["name"] === "string" && g["name"].trim() !== "" ? cut(g["name"].trim()) : null, member_count: Math.min(members, 10_000) });
    }
    out.sort((a, b) => (a.name ?? "￿").localeCompare(b.name ?? "￿"));
    return out.slice(0, LIMITS.groupsMax);
  }

  private async readList(entry: AccountEntry, method: "listContacts" | "listGroups"): Promise<unknown[]> {
    if (entry.unlinked_at !== null) throw new RelayError(503, "unavailable");
    try {
      const r = await this.o.cli.rpc(method, { account: entry.account });
      if (!Array.isArray(r)) throw new CliError("malformed", true);
      return r;
    } catch (e) {
      if (e instanceof CliError && e.code === "rpc") void this.refreshAccounts();
      throw new RelayError(503, "unavailable");
    }
  }

  // ---- local unlink (6.1) ----

  async unlinkLocal(lane: string, raw: unknown): Promise<{ state: "removed" }> {
    const req = parse(connectionOnlyRequestSchema, raw);
    const entry = this.o.accounts.get(req.connection_id);
    const attemptId = this.attemptOf(req.connection_id);
    if (entry === undefined) {
      const a = attemptId === undefined ? undefined : this.attempts.get(attemptId);
      if (a !== undefined && a.lane !== lane) throw new RelayError(403, "wrong_lane");
      if (a !== undefined && a.state === "waiting") a.state = "expired"; // a late link then removes itself (finishLink)
      return { state: "removed" }; // nothing known: already removed
    }
    if (entry.lane !== lane) throw new RelayError(403, "wrong_lane");
    // Only `deleteLocalAccountData`, with `ignoreRegistered` (the phone still has to unlink the device): never unregister.
    if (!(await this.removeLocal(entry.account))) {
      const gone = await this.isListed(entry);
      if (gone !== false) throw new RelayError(503, "unavailable"); // still listed, or signal-cli cannot say
    }
    this.o.accounts.remove(req.connection_id);
    this.o.log.info("unlinked_local", { lane, connection_id: req.connection_id });
    return { state: "removed" };
  }

  /** true listed, false not listed, null cannot tell */
  private async isListed(entry: AccountEntry): Promise<boolean | null> {
    try {
      const set = this.listedIds(await this.o.cli.rpc("listAccounts", {}));
      return set.has(entry.aci) || (entry.number !== null && set.has(entry.number));
    } catch {
      return null;
    }
  }

  // ---- unlinked device (6.2) ----

  private listedAccounts(result: unknown): { aci: string | null; number: string | null }[] {
    if (!Array.isArray(result)) throw new CliError("malformed", true);
    const out: { aci: string | null; number: string | null }[] = [];
    for (const item of result) {
      if (typeof item !== "object" || item === null) continue;
      const a = item as Record<string, unknown>;
      out.push({ aci: typeof a["aci"] === "string" ? a["aci"].toLowerCase() : null, number: typeof a["number"] === "string" ? a["number"] : null });
    }
    return out;
  }

  private listedIds(result: unknown): Set<string> {
    const set = new Set<string>();
    if (!Array.isArray(result)) throw new CliError("malformed", true);
    for (const item of result) {
      if (typeof item !== "object" || item === null) continue;
      const a = item as Record<string, unknown>;
      if (typeof a["aci"] === "string") set.add(a["aci"].toLowerCase());
      if (typeof a["number"] === "string") set.add(a["number"]);
    }
    return set;
  }

  /** `listAccounts`; an account of the map that is no longer listed is marked unlinked once, one event for T-391. Never re-links. */
  refreshAccounts(throttled = false): Promise<void> {
    if (this.refreshing !== null) return this.refreshing;
    if (throttled && this.o.clock.now() - this.lastRefreshAt < RECHECK_GAP_MS) return Promise.resolve();
    this.lastRefreshAt = this.o.clock.now();
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    let listed: Set<string>;
    let raw: { aci: string | null; number: string | null }[];
    try {
      const result = await this.o.cli.rpc("listAccounts", {});
      listed = this.listedIds(result);
      raw = this.listedAccounts(result);
    } catch {
      this.listOk = false; // cannot tell: nothing is marked
      return;
    }
    this.listOk = true;
    await this.removeOrphans(raw);
    for (const [id, e] of this.o.accounts.all()) {
      const present = listed.has(e.aci) || (e.number !== null && listed.has(e.number));
      if (!present && e.unlinked_at === null) {
        const at = ISO(this.o.clock.now());
        this.o.accounts.setUnlinked(id, at);
        this.o.log.warn("account_unlinked", { lane: e.lane, connection_id: id });
        try {
          await this.o.seams?.onUnlinked?.({ connection_id: id, lane: e.lane, at });
        } catch {
          this.o.log.error("unlinked_hook_failed", { lane: e.lane, connection_id: id });
        }
      } else if (present && e.unlinked_at !== null) {
        this.o.accounts.setUnlinked(id, null);
        this.o.log.info("account_listed_again", { lane: e.lane, connection_id: id });
      }
    }
  }

  /**
   * An account that signal-cli lists but that is in no entry of the map (a link that finished after the relay stopped
   * waiting, or across a restart) is removed locally: `deleteLocalAccountData`, never `unregister`. Not while a link is
   * still finishing (the account may be about to be stored). One log line, no number and no id.
   */
  private async removeOrphans(listed: { aci: string | null; number: string | null }[]): Promise<void> {
    if (this.finishing > 0) return;
    const known = this.o.accounts.all();
    for (const a of listed) {
      if (a.aci === null && a.number === null) continue;
      const mapped = known.some(([, e]) => (a.aci !== null && e.aci === a.aci) || (a.number !== null && e.number === a.number));
      if (mapped || this.finishing > 0) continue;
      const ok = await this.removeLocal((a.number ?? a.aci) as string);
      this.o.log.warn(ok ? "orphan_account_removed" : "orphan_account_remove_failed", {});
    }
  }

  // ---- health (6.1) ----

  async health(lane: string): Promise<HealthAnswer> {
    const checkOk = await this.o.cli.check();
    if (checkOk) {
      try {
        const v = (await this.o.cli.rpc("version", {})) as { version?: unknown } | null;
        if (typeof v?.version === "string" && /^[0-9A-Za-z.+_-]{1,32}$/.test(v.version)) this.cachedVersion = v.version;
      } catch {
        /* keep the last known version */
      }
      await this.refreshAccounts();
    } else {
      this.listOk = false;
    }
    const accounts = this.o.accounts.forLane(lane).map(([id, e]) => ({
      connection_id: id,
      state: (e.unlinked_at !== null ? "unlinked" : this.listOk === true ? "ok" : "unknown") as "ok" | "unlinked" | "unknown",
      last_event_at: this.o.seams?.lastEventAt?.(id) ?? null,
    }));
    return {
      relay_version: RELAY_VERSION,
      program_version: this.cachedVersion,
      program_released_on: this.o.releasedOn(),
      program_check_ok: checkOk,
      instance_ok: this.o.instanceOk(),
      accounts,
      queue: this.o.seams?.queueStats?.(lane) ?? { pending: 0, oldest_at: null, dropped_total: 0 },
    } as HealthAnswer;
  }
}
