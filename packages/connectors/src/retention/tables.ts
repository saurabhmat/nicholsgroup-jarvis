// The tables the purge job covers today (T-042). Each entry calls a SQL purge function; later tasks add theirs with
// `retentionRegistry.register(...)` (assistant ai.* with T-103, approvals payloads with T-112 and so on).
import type { WebhookStore } from "../webhooks/store";
import type { RetentionStore } from "./store";
import type { RetentionDeclaration, RetentionTable } from "./types";

// The brain tables are not purged here: they are declared (retentionRegistry.declare) by the brain module, wired in the
// web app's Inngest route — owner-authored pages kept until deleted, imports cleaned by their own hourly job (T-210).
export function defaultRetentionTables(deps: { store: RetentionStore; webhooks: Pick<WebhookStore, "purge"> }): RetentionTable[] {
  const { store, webhooks } = deps;
  return [
    { id: "comms.message_index", class: "comms", purge: async (lane, days) => store.purgeMessageIndex(lane, need(days)) },
    { id: "cal.event_index", class: "calendar", purge: async (lane, days) => store.purgeEventIndex(lane, need(days)) },
    // Receipts older than the window; the database refuses under 7 days.
    { id: "core.webhook_events", class: "webhooks", purge: async (lane, days) => webhooks.purge(lane, need(days)) },
    // Stored bodies must not outlive store_content_bodies (T-039 note). Decided by the lane policy in SQL, not by days.
    { id: "raw.source_records", class: "policy", purge: (lane) => store.purgeSourceRecordBodies(lane) },
    // Fixed 90-day window set in SQL (T-196): operational error rows for provider support, not a lane setting.
    { id: "core.connector_api_errors", class: "policy", purge: (lane) => store.purgeConnectorApiErrors(lane) },
    // Rows of removed change-notification subscriptions: a fixed 30 days in SQL (T-068); live rows are never purged.
    { id: "core.push_subscriptions", class: "policy", purge: (lane) => store.purgePushSubscriptions(lane) },
    // The portal's own Teams read markers (T-282): ids and a time only; a fixed 90 days untouched in SQL, and every marker of a disconnected connection.
    { id: "comms.teams_chat_reads", class: "policy", purge: (lane) => store.purgeTeamsChatReads(lane) },
    // The Teams new-notice times (T-289): times and a capped counter only; deleted with the connection, and here for every disconnected connection whose purger failed.
    { id: "comms.teams_activity", class: "policy", purge: (lane) => store.purgeTeamsActivity(lane) },
    // The kept text of Signal messages (T-395): past its own timer or the company's retention days (set when the row was written), of disconnected connections, and ALL of it when the policy stops keeping text; then
    // conversations left empty. Decided in SQL; the signal.purge job runs the same function every 5 minutes, this daily pass is the safety net.
    { id: "comms.signal_messages", class: "policy", purge: (lane) => store.purgeSignal(lane) },
  ];
}

function need(days: number | null): number {
  if (days === null) throw new Error("retention: days required for this class");
  return days;
}

/**
 * Signal tables the purge job does not purge by itself (T-395): the conversations go with their last message (`comms.signal_messages` purge above), the health row is one content-free row per company.
 * Catalog only (registry.declare).
 */
export const SIGNAL_RETENTION: readonly RetentionDeclaration[] = [
  { id: "comms.signal_conversations", rule: "own_job", job: "signal.purge", reason: "A conversation row (an id, a kind, a title as last received) is deleted with the purge of its last message, by comms.signal_purge (every 5 minutes)." },
  { id: "comms.signal_bridge_health", rule: "until_deleted", reason: "One row per company: the last bridge reading (a version, a date, two counts, a fixed error code); no message, name or number." },
];
