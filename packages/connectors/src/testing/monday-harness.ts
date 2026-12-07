// A wired Monday client over in-memory twins (T-378 tests only): the REAL Monday guard, API client, reads, connect and disconnect, with the database-backed pieces (Vault, connection rows, settings, the
// error store, the reconnect recorder) replaced by in-memory versions, and Monday replaced by the MSW fake in ./msw/monday. Every Vault read, settings read and logged line is recorded, so a test can prove
// that a refused call read nothing and that a token never reached a log, an error or a record.
import { randomUUID } from "node:crypto";
import type { MondayConfig } from "@nichols/core/lane-config";
import { mondaySchema } from "@nichols/core/lane-config";
import { ACCOUNT_IN_USE_MESSAGE, ConnectorError } from "../contract/errors";
import { mintLaneBoundConnection, type LaneBoundConnection } from "../contract/lane-bound";
import type { ConnectorErrorInfo } from "../contract/schemas";
import { createApiErrorSink } from "../error-log/sink";
import { createConnectorLogger, type LogEntry } from "../log/index";
import { createMondayApi } from "../monday/api";
import { createMondayConnect } from "../monday/connect";
import { createMondayDisconnect } from "../monday/disconnect";
import { createMondayGuard } from "../monday/guard";
import { createMondayReads } from "../monday/reader";
import { createMondayWriteGuard } from "../monday/write-guard";
import { createMondayReconciler } from "../monday/reconciler";
import { createMondayWriter, type MondayApprovedAction } from "../monday/writer";
import { createMondayWriteClient } from "../monday/write-client";
import { SecretValue } from "../vault/secret";
import type { ConnectionStore } from "../vault/connections";
import type { TokenVault } from "../vault/tokens";
import { FAKE_MONDAY_TOKEN, type FakeMonday } from "./msw/monday/handlers";

export const MONDAY_TEST_USER = "00000000-0000-4000-8000-0000000a0378";

type Row = { id: string; lane_id: string; provider: "monday"; external_account_id: string; status: "pending" | "active" | "degraded" | "reconnect_required" | "disconnected" };

/** A `monday` settings section for a test (defaults applied by the real schema): one dashboard with the given boards. */
export function mondaySettings(over: Partial<MondayConfig> & { boards?: string[]; folder?: string | null } = {}): MondayConfig {
  const { boards = ["9000000001", "9000000002"], folder = null, ...rest } = over;
  return mondaySchema.parse({
    enabled: true,
    dashboards: [
      {
        id: "main",
        name: "Main",
        folder_id: folder,
        sections: [{ title: "Active", companies: [{ name: "Alpha Co", boards: boards.map((id) => ({ id, name: `Board ${id}` })) }] }],
      },
    ],
    ...rest,
  });
}

export type MondayHarnessOptions = {
  fake: FakeMonday;
  /** lane -> settings (`null` = no section). Default: PKG with `mondaySettings()`. */
  lanes?: Record<string, MondayConfig | null>;
  /** The token stored for connections seeded with `seed` (default the fake's token). */
  token?: string;
  now?: () => number;
  /** Test hook: a short timeout for the timeout switch of the fake. */
  httpOptions?: { timeoutMs?: number };
  /** The writer's database claim check (default: every action is claimed and open). */
  claimOpen?: (actionId: string) => boolean;
};

/** An approved Monday action as the writer takes it (the hash is computed by the test). */
export type { MondayApprovedAction };

export function createMondayHarness(options: MondayHarnessOptions) {
  const rows = new Map<string, Row>();
  const secrets = new Map<string, string>();
  const lanes: Record<string, MondayConfig | null> = { ...(options.lanes ?? { PKG: mondaySettings() }) };
  const version = { n: 1 };
  const counters = { vaultReads: 0, settingsReads: 0, stores: 0 };
  const logs: LogEntry[] = [];
  const recorded: ConnectorErrorInfo[] = [];
  const reconnects: ConnectorErrorInfo[] = [];
  const accountsInUse = new Set<string>();
  const logger = createConnectorLogger({ sink: (e) => logs.push(e) });

  const mint = (row: Row): LaneBoundConnection =>
    mintLaneBoundConnection({ ...row, features: {}, features_checked_at: null, token_expires_at: null, last_sync_at: null, last_error: null });

  const connections: ConnectionStore = {
    async ensureConnection(laneId, provider, externalAccountId) {
      if (accountsInUse.has(externalAccountId)) throw new ConnectorError({ kind: "forbidden", message: ACCOUNT_IN_USE_MESSAGE });
      const found = [...rows.values()].find((r) => r.lane_id === laneId && r.provider === provider && r.external_account_id === externalAccountId);
      if (found) return mint(found);
      const row: Row = { id: randomUUID(), lane_id: laneId, provider: provider as "monday", external_account_id: externalAccountId, status: "pending" };
      rows.set(row.id, row);
      return mint(row);
    },
    async findById() {
      return null;
    },
    async setFeatures() {},
    async listMailAccounts() {
      return [];
    },
    async findConnection(laneId, provider) {
      const row = [...rows.values()].reverse().find((r) => r.lane_id === laneId && r.provider === provider && r.status !== "disconnected");
      return row ? mint(row) : null;
    },
  };

  const vault: Pick<TokenVault, "getToken" | "storeToken" | "revokeToken"> = {
    async getToken(laneId, conn) {
      counters.vaultReads += 1;
      const v = secrets.get(conn.id);
      if (conn.lane_id !== laneId || v === undefined) throw new ConnectorError({ kind: "not_found", message: "No stored credential for this connection" });
      return new SecretValue(v);
    },
    async storeToken(laneId, conn, secret) {
      counters.stores += 1;
      const row = rows.get(conn.id);
      if (!row || row.lane_id !== laneId) throw new ConnectorError({ kind: "not_found", message: "No stored credential for this connection" });
      secrets.set(conn.id, secret.reveal());
      row.status = "active";
    },
    async revokeToken(laneId, conn) {
      const row = rows.get(conn.id);
      if (!row || row.lane_id !== laneId) throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
      const had = secrets.delete(conn.id);
      row.status = "disconnected";
      return had;
    },
  };

  const columnAllowlist: string[] = [];
  const settings = {
    async read(laneId: string) {
      counters.settingsReads += 1;
      const monday = laneId in lanes ? lanes[laneId] ?? null : null;
      return { version: version.n, monday, columnAllowlist: [...columnAllowlist] };
    },
  };
  const loader = {
    async loadConnection(laneId: string, id: string): Promise<LaneBoundConnection> {
      const row = rows.get(id);
      if (!row || row.lane_id !== laneId) throw new ConnectorError({ kind: "not_found", message: "Connection not found" });
      return mint(row);
    },
  };
  const guard = createMondayGuard({ connections: { load: (laneId, id) => loader.loadConnection(laneId, id) }, settings });
  const errors = createApiErrorSink({ store: { insert: async (_l, _c, row) => void recorded.push({ ...row } as unknown as ConnectorErrorInfo) }, messageFor: () => "Monday did not answer", logger });
  const api = createMondayApi({
    guard,
    vault,
    errors: { record: async (_l, _c, info) => void recorded.push(info) },
    onReconnectRequired: async (_l, c, info) => {
      reconnects.push(info);
      const row = rows.get(c.id);
      if (row) row.status = "reconnect_required";
    },
    logger,
    ...(options.now ? { now: options.now } : {}),
    ...(options.httpOptions ? { httpOptions: options.httpOptions } : {}),
  });
  void errors;
  const reads = createMondayReads(api);
  // T-381: the write client, the writer and the reconciler over the same guard, Vault and fake. `meters` counts every request the write side reports (one per Monday request, reads included).
  const meters: string[] = [];
  const claimed = new Map<string, Set<string>>();
  const claimedStore = {
    async claimedExternalIds(_l: string, _c: string, except: string, ids: readonly string[]) {
      return ids.filter((id) => [...claimed.entries()].some(([action, set]) => action !== except && set.has(id)));
    },
  };
  const write = createMondayWriteClient({
    guard,
    vault,
    errors: { record: async (_l, _c, info) => void recorded.push(info) },
    onReconnectRequired: async (_l, c, info) => {
      reconnects.push(info);
      const row = rows.get(c.id);
      if (row) row.status = "reconnect_required";
    },
    logger,
    ...(options.now ? { now: options.now } : {}),
    ...(options.httpOptions ? { httpOptions: options.httpOptions } : {}),
  });
  const readDeps = { guard, reads, meter: (laneId: string) => void meters.push(laneId), claimed: claimedStore, logger, ...(options.now ? { now: options.now } : {}) };
  const writer = createMondayWriter({ ...readDeps, write, claims: { claimOpen: async (_l, id) => (options.claimOpen ? options.claimOpen(id) : true) }, sleep: async () => undefined, lookupPauseMs: 0 });
  const reconciler = createMondayReconciler(readDeps);
  const writeGuard = createMondayWriteGuard({ guard, reads });
  const connect = createMondayConnect({ api, connections, vault, settings });
  const disconnect = createMondayDisconnect({ loader, vault });

  /** A usable connection stored with `token` (default the fake's). */
  async function seed(laneId = "PKG", token: string = options.token ?? FAKE_MONDAY_TOKEN, externalId = "5000001:100001"): Promise<LaneBoundConnection> {
    const conn = await connections.ensureConnection(laneId, "monday", externalId);
    await vault.storeToken(laneId, conn, new SecretValue(token), null);
    counters.stores = 0;
    return (await connections.findConnection(laneId, "monday")) as LaneBoundConnection;
  }

  return {
    api,
    reads,
    write,
    writer,
    reconciler,
    writeGuard,
    meters,
    /** Records an id as another action's own (the lookups never take it as this one). */
    claimIds: (actionId: string, ids: string[]) => void claimed.set(actionId, new Set(ids)),
    columnAllowlist,
    connect,
    disconnect,
    guard,
    connections,
    seed,
    rows,
    secrets,
    lanes,
    counters,
    logs,
    recorded,
    reconnects,
    accountsInUse,
    /** A new settings version (cache keys change with it). */
    bumpVersion: () => void (version.n += 1),
    version: () => version.n,
  };
}
export type MondayHarness = ReturnType<typeof createMondayHarness>;
