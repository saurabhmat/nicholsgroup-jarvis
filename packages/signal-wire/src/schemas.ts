// The wire contract of the Signal bridge (docs/specs/signal.md 6.1 and 6.2): every relay request and answer and every
// incoming event, as strict Zod schemas. Imported by the relay (services/signal-bridge) and by the portal's connector,
// so both sides check the same shapes. Nothing here reads a number, a secret or a message: shapes and bounds only.
import { z } from "zod";

/** Bounds of the contract (spec 6.1, 6.2, 10.1). */
export const LIMITS = {
  /** an incoming message's text is cut here, then CUT_SUFFIX is added */
  eventTextMax: 10_000,
  /** the text of one send (spec 10.1) */
  sendTextMax: 2_000,
  nameMax: 80,
  batchMax: 50,
  bodyMaxBytes: 256 * 1024,
  contactsMax: 2_000,
  groupsMax: 500,
  attachmentCountMax: 100,
  expiresInSecondsMax: 31_536_000,
  deviceNameMax: 32,
  linkUriMax: 2_048,
} as const;

export const CUT_SUFFIX = "(cut; open Signal)";

/** Fixed device name the portal gives the linked device (spec 6.1). */
export const DEVICE_NAME = "Nichols Portal";

// ---- ids as patterns (never free strings) ----
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const uuidSchema = z.string().regex(UUID, "uuid");
/** the portal's connection id, the action id and the link attempt id are lower-case UUIDs */
export const connectionIdSchema = uuidSchema;
export const actionIdSchema = uuidSchema;
export const attemptIdSchema = uuidSchema;
/** a Signal account id (ACI): a lower-case UUID */
export const aciSchema = uuidSchema;
/** a Signal group id: base64 (standard or URL-safe alphabet), at most 64 characters */
export const groupIdSchema = z.string().regex(/^[A-Za-z0-9+/_-]{1,64}={0,2}$/, "group id").max(64);
/** the company code used as the lane in signatures and headers (spec 4.3); the code itself is data, never code */
export const laneCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, "lane code");
export const bridgeIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "bridge id");
const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(self|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):[0-9]{1,16}:(message|sent_elsewhere|edit|remote_delete|unlinked)$/;
export const eventIdSchema = z.string().max(120).regex(EVENT_ID, "event id");

const msSchema = z.number().int().positive().max(9_007_199_254_740_991);
const isoSchema = z.iso.datetime({ offset: true });
const nameSchema = z.string().max(LIMITS.nameMax);
/** true when the text holds a control character other than newline and tab (spec 10.1) */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c < 0x20 && c !== 0x0a && c !== 0x09) || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

// ---- relay requests and answers (spec 6.1) ----
export const linkStartRequestSchema = z
  .object({ connection_id: connectionIdSchema, device_name: z.string().regex(/^[A-Za-z0-9 ._-]{1,32}$/, "device name") })
  .strict();
export const linkStartAnswerSchema = z
  .object({
    attempt_id: attemptIdSchema,
    link_uri: z.string().max(LIMITS.linkUriMax).startsWith("sgnl://linkdevice?"),
    expires_at: isoSchema,
  })
  .strict();

export const linkStatusRequestSchema = z.object({ connection_id: connectionIdSchema, attempt_id: attemptIdSchema }).strict();
export const linkStatusAnswerSchema = z
  .object({
    state: z.enum(["waiting", "linked", "expired", "failed"]),
    aci: aciSchema.optional(),
    /** the last two digits only */
    number_hint: z.string().regex(/^[0-9]{2}$/).optional(),
  })
  .strict();

export const recipientSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("direct"), aci: aciSchema }).strict(),
  z.object({ kind: z.literal("group"), group_id: groupIdSchema }).strict(),
]);

export const sendRequestSchema = z
  .object({
    connection_id: connectionIdSchema,
    action_id: actionIdSchema,
    to: recipientSchema,
    text: z
      .string()
      .min(1)
      .max(LIMITS.sendTextMax)
      .refine((t) => !hasControl(t), "control characters"),
  })
  .strict();

/** one per-recipient result of signal-cli's `send`: the outcome only, never an address (spec 6.1, 10.4) */
export const sendResultTypeSchema = z.enum([
  "SUCCESS",
  "NETWORK_FAILURE",
  "UNREGISTERED_FAILURE",
  "IDENTITY_FAILURE",
  "RATE_LIMIT_FAILURE",
  "INVALID_PRE_KEY_FAILURE",
]);
export const sendRefusalCodeSchema = z.enum(["rate_limited", "unlinked", "bad_recipient", "too_long", "unavailable"]);
const sendResultsSchema = z.array(z.object({ type: sendResultTypeSchema }).strict()).max(1_000);
export const sendAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("sent"), timestamp: msSchema, results: sendResultsSchema }).strict(),
  // spec 6.1: the first answer again, with its results (T-390 added `results`: the writer needs them to decide the state)
  z.object({ state: z.literal("already_sent"), timestamp: msSchema, results: sendResultsSchema }).strict(),
  z.object({ state: z.literal("refused"), code: sendRefusalCodeSchema }).strict(),
]);

export const sentLookupRequestSchema = z.object({ connection_id: connectionIdSchema, action_id: actionIdSchema }).strict();
export const sentLookupAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("sent"), timestamp: msSchema, results: sendResultsSchema }).strict(),
  z.object({ state: z.literal("not_sent") }).strict(),
  z.object({ state: z.literal("unknown") }).strict(),
]);

export const connectionOnlyRequestSchema = z.object({ connection_id: connectionIdSchema }).strict();
export const contactsAnswerSchema = z
  .array(z.object({ aci: aciSchema, name: nameSchema.nullable() }).strict())
  .max(LIMITS.contactsMax);
export const groupsAnswerSchema = z
  .array(z.object({ group_id: groupIdSchema, name: nameSchema.nullable(), member_count: z.number().int().min(0).max(10_000) }).strict())
  .max(LIMITS.groupsMax);
export const unlinkLocalAnswerSchema = z.object({ state: z.literal("removed") }).strict();

export const healthAnswerSchema = z
  .object({
    relay_version: z.string().min(1).max(32),
    program_version: z.string().min(1).max(32),
    program_released_on: z.iso.date(),
    program_check_ok: z.boolean(),
    /** spec 6.1 and 4.5: this relay holds the instance lock (false: a second instance was refused or the lock was lost) */
    instance_ok: z.boolean(),
    accounts: z
      .array(
        z
          .object({
            connection_id: connectionIdSchema,
            state: z.enum(["ok", "unlinked", "unknown"]),
            last_event_at: isoSchema.nullable(),
          })
          .strict(),
      )
      .max(1_000),
    queue: z.object({ pending: z.number().int().min(0), oldest_at: isoSchema.nullable(), dropped_total: z.number().int().min(0) }).strict(),
  })
  .strict();

/** The fixed error codes a relay answers with a non-2xx status (never signal-cli's own text). */
export const relayErrorCodeSchema = z.enum([
  "missing_header",
  "bad_timestamp",
  "stale_timestamp",
  "bad_nonce",
  "replayed_nonce",
  "bad_signature",
  "unknown_lane",
  "body_too_large",
  "wrong_lane",
  "unknown_connection",
  "bad_request",
  "not_found",
  "busy",
  "unavailable",
  "internal",
]);
export const relayErrorSchema = z.object({ error: relayErrorCodeSchema }).strict();
export type RelayErrorCode = z.infer<typeof relayErrorCodeSchema>;

// ---- incoming events (spec 6.2) ----
export const conversationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("direct"), aci: aciSchema }).strict(),
  z.object({ kind: z.literal("group"), group_id: groupIdSchema, group_name: nameSchema.optional() }).strict(),
]);
const authorSchema = z.union([aciSchema, z.literal("self")]);
const eventText = z.string().max(LIMITS.eventTextMax + CUT_SUFFIX.length);
const flagsSchema = z.object({ view_once: z.boolean(), sticker: z.boolean(), unsupported: z.boolean() }).strict();

const messageBase = {
  event_id: eventIdSchema,
  connection_id: connectionIdSchema,
  conversation: conversationSchema,
  author_name: nameSchema.nullable(),
  sent_at: msSchema,
  /** null for a view-once message, an attachment-only message, a sticker or an unsupported kind */
  text: eventText.nullable(),
  expires_in_s: z.number().int().min(0).max(LIMITS.expiresInSecondsMax),
  attachment_count: z.number().int().min(0).max(LIMITS.attachmentCountMax),
  flags: flagsSchema,
};
export const messageEventSchema = z.object({ kind: z.literal("message"), author_aci: aciSchema, ...messageBase }).strict();
/** the person wrote on the phone or Desktop: the author is the account itself */
export const sentElsewhereEventSchema = z.object({ kind: z.literal("sent_elsewhere"), author_aci: z.literal("self"), ...messageBase }).strict();
export const editEventSchema = z
  .object({
    kind: z.literal("edit"),
    event_id: eventIdSchema,
    connection_id: connectionIdSchema,
    conversation: conversationSchema,
    author_aci: authorSchema,
    sent_at: msSchema,
    target_sent_at: msSchema,
    text: eventText,
  })
  .strict();
export const remoteDeleteEventSchema = z
  .object({
    kind: z.literal("remote_delete"),
    event_id: eventIdSchema,
    connection_id: connectionIdSchema,
    conversation: conversationSchema,
    author_aci: authorSchema,
    sent_at: msSchema,
    target_sent_at: msSchema,
  })
  .strict();
export const unlinkedEventSchema = z.object({ kind: z.literal("unlinked"), event_id: eventIdSchema, connection_id: connectionIdSchema }).strict();

export const eventSchema = z.discriminatedUnion("kind", [
  messageEventSchema,
  sentElsewhereEventSchema,
  editEventSchema,
  remoteDeleteEventSchema,
  unlinkedEventSchema,
]);

/** Relay to portal: `POST /api/webhooks/signal`, at most 50 events a batch (spec 6.2). */
export const webhookBatchSchema = z.object({ events: z.array(eventSchema).min(1).max(LIMITS.batchMax) }).strict();
export const webhookAnswerSchema = z.object({ accepted: z.array(eventIdSchema).max(LIMITS.batchMax) }).strict();

export type SignalEvent = z.infer<typeof eventSchema>;
export type SignalConversation = z.infer<typeof conversationSchema>;
export type SendRequest = z.infer<typeof sendRequestSchema>;
export type SendAnswer = z.infer<typeof sendAnswerSchema>;
export type HealthAnswer = z.infer<typeof healthAnswerSchema>;
export type WebhookBatch = z.infer<typeof webhookBatchSchema>;
