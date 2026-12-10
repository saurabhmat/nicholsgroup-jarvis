// A wired Signal connector over in-memory twins (T-394 tests only): the REAL guard, client, links and health checks, with the database-backed pieces (settings, the Vault, connection rows, the link store,
// the health record) replaced by in-memory versions that keep the SQL's rules that matter here (lane-checked rows, D-23: one Signal account in one company, the per-person limit, the pending
// placeholder). Every Vault read and every settings read is counted, so a "refused before any call" test can prove nothing was read and nothing was sent. The bridge is the MSW fake in ./fake-bridge.
import { randomUUID } from "node:crypto";
import type { SignalConfig } from "@nichols/core/lane-config";
import { generateSecret } from "@nichols/signal-wire";
import { ACCOUNT_IN_USE_MESSAGE, ConnectorError } from "../contract/errors";
import { mintLaneBoundConnection, type LaneBoundConnection } from "../contract/lane-bound";
import type { Connection } from "../contract/schemas";
import { createConnectorLogger, type LogEntry } from "../log/index";
import { SecretValue } from "../vault/secret";
import type { SignalRecipient } from "./actions-store";
import { createSignalClient } from "./client";
import { SIGNAL_LIMIT_MESSAGE } from "./constants";
import { createSignalGuard, createSignalLaneGuard } from "./guard";
import { createSignalBridgeCheck, createSignalHealth } from "./health";
import { createSignalReconciler } from "./reconciler";
import { createSignalCall } from "./signed-call";
import { createSignalWriter } from "./writer";
import type { BridgeHealthRecord } from "./health-store";
import { createSignalLinks } from "./links";
import type { SignalLinkStore } from "./link-store";
import type { SignalSecrets, SignalSecretStore } from "./secrets";
import type { SignalSettingsReader } from "./settings";
import type { FakeBridge } from "./fake-bridge";

export const PERSON_A = "00000000-0000-4000-8000-0000000000a1";
export const PERSON_B = "00000000-0000-4000-8000-0000000000b2";
export const PERSON_C = "00000000-0000-4000-8000-0000000000c3";

export const signalConfig = (patch: Partial<SignalConfig> = {}): SignalConfig => ({
  enabled: true,
  features: ["read"],
  max_accounts_per_person: 1,
  link_roles: ["owner"],
  bridge: { id: "bridge-1", url: "https://bridge.example.test" },
  show_in_group: true,
  show_in_company: true,
  ...patch,
});

type Row = { -readonly [K in keyof Connection<"signal">]: Connection<"signal">[K] };

export type SignalHarness = ReturnType<typeof createSignalHarness>;

export function createSignalHarness(options: { bridge: FakeBridge; /** a company's own bridge, when it has one (default: `bridge`) */ bridges?: Record<string, FakeBridge>; lanes?: Record<string, SignalConfig | null>; now?: () => number }) {
  const now = options.now ?? Date.now;
  const bridgeOf = (laneId: string): FakeBridge => options.bridges?.[laneId] ?? options.bridge;
  const hints = new Map<string, string>();
  const settings = new Map<string, SignalConfig | null>(Object.entries(options.lanes ?? { AA: signalConfig(), BB: signalConfig({ bridge: { id: "bridge-2", url: "https://bridge-two.example.test" } }) }));
  const counters = { settingsReads: 0, vaultReads: 0, vaultForgets: 0 };
  const logs: LogEntry[] = [];
  const logger = createConnectorLogger({ sink: (e) => logs.push(e) });
  const rows = new Map<string, Row>();
  const secrets = new Map<string, { current: { to: string; from: string }; previous: { to: string; from: string } | null }>();
  const healthRecords = new Map<string, BridgeHealthRecord>();
  const disconnected: string[] = [];
  /** Disconnect's purge of the open send actions, with how many local unlinks the bridge had seen when it ran (T-397: the purge comes first). */
  const purged: { connectionId: string; unlinksSeen: number }[] = [];
  const flags = { purgeFails: false };
  /** The recipient the database would read for an approved send (by action id), and the claims it would hold open (action id -> hash and approver). */
  const recipients = new Map<string, SignalRecipient>();
  const openClaims = new Map<string, { hash: string; approvedBy: string }>();

  const settingsReader: SignalSettingsReader = {
    async read(laneId) {
      counters.settingsReads += 1;
      if (!settings.has(laneId)) throw new ConnectorError({ kind: "connection_unavailable", message: "Lane is not available for configuration access" });
      return { version: 1, signal: settings.get(laneId) ?? null };
    },
  };
  const secretStore: SignalSecretStore = {
    async read(laneId) {
      counters.vaultReads += 1;
      const s = secrets.get(laneId);
      if (!s) return null;
      const pair = (p: { to: string; from: string }) => ({ to: new SecretValue(p.to), from: new SecretValue(p.from) });
      return { current: pair(s.current), previous: s.previous ? pair(s.previous) : null } satisfies SignalSecrets;
    },
    async forgetPrevious(laneId) {
      counters.vaultForgets += 1;
      const s = secrets.get(laneId);
      if (!s?.previous) return 0;
      s.previous = null;
      return 2;
    },
  };
  /** Stores a pair for the company, as Create secrets does, and makes the fake bridge accept its `to_bridge` secret (the bridge's variables). Returns the values. */
  function storeSecrets(laneId: string, opts: { bridgeAccepts?: "current" | "previous" | "both" | "none" } = {}) {
    const pair = { to: generateSecret(), from: generateSecret() };
    const old = secrets.get(laneId)?.current ?? null;
    secrets.set(laneId, { current: pair, previous: old });
    const accepts = opts.bridgeAccepts ?? "current";
    bridgeOf(laneId).acceptedSecrets.set(laneId, accepts === "current" ? [pair.to] : accepts === "none" ? [] : accepts === "previous" ? (old ? [old.to] : []) : old ? [pair.to, old.to] : [pair.to]);
    return pair;
  }

  const loader = {
    async loadConnection(laneId: string, id: string): Promise<LaneBoundConnection<string>> {
      const r = rows.get(id);
      if (!r || r.lane_id !== laneId) throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
      return mintLaneBoundConnection({ ...r, features: { ...r.features } } as unknown as Connection<string>);
    },
  };
  /** A seeded connection row (any status, any owner, any company). */
  function seed(laneId: string, owner: string, patch: Partial<Row> = {}): LaneBoundConnection<"signal"> {
    const id = patch.id ?? randomUUID();
    const row: Row = {
      id,
      lane_id: laneId,
      provider: "signal",
      external_account_id: `11111111-1111-4111-8111-${String(rows.size + 1).padStart(12, "0")}`,
      status: "active",
      features: { signal_read: true, signal_send: false },
      features_checked_at: null,
      token_expires_at: null,
      last_sync_at: null,
      last_error: null,
      owner_user_id: owner,
      ...patch,
    };
    rows.set(id, row);
    bridgeOf(laneId).connections.set(id, laneId);
    return mintLaneBoundConnection(row as unknown as Connection<"signal">);
  }

  const linkStore: SignalLinkStore = {
    async createPending(laneId, owner, features) {
      for (const [id, r] of rows) if (r.lane_id === laneId && r.owner_user_id === owner && r.status === "pending") rows.delete(id);
      const id = randomUUID();
      rows.set(id, { id, lane_id: laneId, provider: "signal", external_account_id: `pending:${id}`, status: "pending", features: { signal_read: features.read, signal_send: features.send }, features_checked_at: null, token_expires_at: null, last_sync_at: null, last_error: null, owner_user_id: owner });
      return id;
    },
    async countUsable(laneId, owner) {
      return [...rows.values()].filter((r) => r.lane_id === laneId && r.owner_user_id === owner && r.status !== "pending" && r.status !== "disconnected").length;
    },
    async activate(laneId, id, owner, aci, hint) {
      const r = rows.get(id);
      if (!r || r.lane_id !== laneId || r.owner_user_id !== owner || r.status !== "pending") throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
      // D-23: one Signal account in one company
      if ([...rows.values()].some((o) => o.id !== id && o.provider === "signal" && o.external_account_id === aci && o.status !== "pending" && o.status !== "disconnected" && o.lane_id !== laneId)) throw new ConnectorError({ kind: "forbidden", message: ACCOUNT_IN_USE_MESSAGE });
      const cap = settings.get(laneId)?.max_accounts_per_person ?? 1;
      if ((await linkStore.countUsable(laneId, owner)) >= cap) throw new ConnectorError({ kind: "forbidden", message: SIGNAL_LIMIT_MESSAGE });
      r.external_account_id = aci;
      r.status = "active";
      hints.set(id, hint);
    },
    async deletePending(laneId, id, owner) {
      const r = rows.get(id);
      if (r && r.lane_id === laneId && r.owner_user_id === owner && r.status === "pending") rows.delete(id);
    },
    async purgeActions(laneId, id) {
      if (flags.purgeFails) throw new ConnectorError({ kind: "transient", message: "Connection store unavailable" });
      purged.push({ connectionId: id, unlinksSeen: bridgeOf(laneId).localUnlinks.length });
      return 0;
    },
    async disconnect(laneId, id) {
      const r = rows.get(id);
      if (!r || r.lane_id !== laneId) throw new ConnectorError({ kind: "transient", message: "Connection store unavailable" });
      r.status = "disconnected";
      disconnected.push(id);
    },
  };

  const guard = createSignalGuard({ connections: { load: (laneId, id) => loader.loadConnection(laneId, id) }, settings: settingsReader });
  const laneGuard = createSignalLaneGuard({ settings: settingsReader });
  const client = createSignalClient({ guard, laneGuard, secrets: secretStore, now, timeoutMs: 400, http: { logger } });
  const call = createSignalCall({ secrets: secretStore, now, timeoutMs: 400, http: { logger } });
  const claims = { claimOpen: async (_laneId: string, id: string, hash: string, approvedBy: string) => openClaims.get(id)?.hash === hash && openClaims.get(id)?.approvedBy === approvedBy };
  const writer = createSignalWriter({ guard, call, claims, recipients: { recipient: async (_laneId, id) => recipients.get(id) ?? null }, logger });
  const reconciler = createSignalReconciler({ guard, call, logger });
  const links = createSignalLinks({ client, store: linkStore, settings: settingsReader, loader });
  const bridgeCheck = createSignalBridgeCheck({ client, store: { put: async (laneId, r) => void healthRecords.set(laneId, r) }, now });
  const health = createSignalHealth({ client, guard: (laneId, conn) => guard(laneId, conn), now });

  return { settings, hints, counters, logs, rows, secrets, healthRecords, disconnected, purged, flags, recipients, openClaims, writer, reconciler, secretStore, storeSecrets, loader, seed, linkStore, guard, laneGuard, client, links, bridgeCheck, health, logger };
}
