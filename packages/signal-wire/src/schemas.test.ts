import { describe, expect, it } from "vitest";
import {
  CUT_SUFFIX,
  LIMITS,
  contactsAnswerSchema,
  eventSchema,
  groupsAnswerSchema,
  healthAnswerSchema,
  linkStartAnswerSchema,
  linkStartRequestSchema,
  linkStatusAnswerSchema,
  sendAnswerSchema,
  sendRequestSchema,
  sentLookupAnswerSchema,
  unlinkLocalAnswerSchema,
  webhookAnswerSchema,
  webhookBatchSchema,
} from "./schemas";

const CONN = "11111111-1111-4111-8111-111111111111";
const ACTION = "22222222-2222-4222-8222-222222222222";
const ACI = "33333333-3333-4333-8333-333333333333";
const GROUP = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/AbCdE=";

describe("send request", () => {
  const ok = { connection_id: CONN, action_id: ACTION, to: { kind: "direct", aci: ACI }, text: "hello" };
  it("accepts one direct recipient and one group", () => {
    expect(sendRequestSchema.safeParse(ok).success).toBe(true);
    expect(sendRequestSchema.safeParse({ ...ok, to: { kind: "group", group_id: GROUP } }).success).toBe(true);
  });
  it("refuses two recipients, an attachment, a mention, a quote, an edit and unknown fields (no bulk, no extras)", () => {
    expect(sendRequestSchema.safeParse({ ...ok, to: [{ kind: "direct", aci: ACI }, { kind: "direct", aci: ACI }] }).success).toBe(false);
    expect(sendRequestSchema.safeParse({ ...ok, to: { kind: "direct", aci: ACI, group_id: GROUP } }).success).toBe(false);
    for (const extra of ["attachments", "mentions", "quote", "edit_timestamp", "recipients"]) expect(sendRequestSchema.safeParse({ ...ok, [extra]: [] }).success).toBe(false);
  });
  it("refuses a phone number or a name as the recipient, and bad ids", () => {
    expect(sendRequestSchema.safeParse({ ...ok, to: { kind: "direct", aci: "+15550100" } }).success).toBe(false);
    expect(sendRequestSchema.safeParse({ ...ok, connection_id: "not-a-uuid" }).success).toBe(false);
    expect(sendRequestSchema.safeParse({ ...ok, to: { kind: "group", group_id: "a".repeat(65) } }).success).toBe(false);
    expect(sendRequestSchema.safeParse({ ...ok, action_id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" }).success).toBe(false);
  });
  it("bounds the text: 1 to 2,000 characters, no control characters except newline and tab", () => {
    expect(sendRequestSchema.safeParse({ ...ok, text: "" }).success).toBe(false);
    expect(sendRequestSchema.safeParse({ ...ok, text: "a".repeat(LIMITS.sendTextMax) }).success).toBe(true);
    expect(sendRequestSchema.safeParse({ ...ok, text: "a".repeat(LIMITS.sendTextMax + 1) }).success).toBe(false);
    expect(sendRequestSchema.safeParse({ ...ok, text: "a\nb\tc" }).success).toBe(true);
    for (const bad of ["a\u0000b", "a\u001bb", "a\u007fb", "a\u0085b"]) expect(sendRequestSchema.safeParse({ ...ok, text: bad }).success).toBe(false);
  });
});

describe("link, send, lookup, contacts, groups, health answers", () => {
  it("link start", () => {
    expect(linkStartRequestSchema.safeParse({ connection_id: CONN, device_name: "Nichols Portal" }).success).toBe(true);
    expect(linkStartRequestSchema.safeParse({ connection_id: CONN, device_name: "x".repeat(33) }).success).toBe(false);
    expect(linkStartRequestSchema.safeParse({ connection_id: CONN, device_name: "Nichols Portal", number: "+15550100" }).success).toBe(false);
    expect(linkStartAnswerSchema.safeParse({ attempt_id: ACTION, link_uri: "sgnl://linkdevice?uuid=X&pub_key=X", expires_at: "2026-12-09T12:00:00.000Z" }).success).toBe(true);
    expect(linkStartAnswerSchema.safeParse({ attempt_id: ACTION, link_uri: "https://example.test/", expires_at: "2026-12-09T12:00:00.000Z" }).success).toBe(false);
  });
  it("link status carries the last two digits only", () => {
    expect(linkStatusAnswerSchema.safeParse({ state: "linked", aci: ACI, number_hint: "00" }).success).toBe(true);
    expect(linkStatusAnswerSchema.safeParse({ state: "linked", aci: ACI, number_hint: "+15550100" }).success).toBe(false);
    expect(linkStatusAnswerSchema.safeParse({ state: "linked", number: "+15550100" }).success).toBe(false);
    expect(linkStatusAnswerSchema.safeParse({ state: "waiting" }).success).toBe(true);
  });
  it("send answers", () => {
    expect(sendAnswerSchema.safeParse({ state: "sent", timestamp: 1_800_000_000_000, results: [{ type: "SUCCESS" }] }).success).toBe(true);
    expect(sendAnswerSchema.safeParse({ state: "sent", timestamp: 1, results: [{ type: "SUCCESS", recipientAddress: { number: "+15550100" } }] }).success).toBe(false);
    expect(sendAnswerSchema.safeParse({ state: "already_sent", timestamp: 5, results: [{ type: "SUCCESS" }] }).success).toBe(true);
    expect(sendAnswerSchema.safeParse({ state: "already_sent", timestamp: 5 }).success).toBe(false); // spec 6.1: the first answer's results come with it
    for (const code of ["rate_limited", "unlinked", "bad_recipient", "too_long"]) expect(sendAnswerSchema.safeParse({ state: "refused", code }).success).toBe(true);
    expect(sendAnswerSchema.safeParse({ state: "refused", code: "free text with +15550100" }).success).toBe(false);
  });
  it("lookup answers", () => {
    for (const a of [{ state: "sent", timestamp: 5, results: [{ type: "SUCCESS" }] }, { state: "not_sent" }, { state: "unknown" }]) expect(sentLookupAnswerSchema.safeParse(a).success).toBe(true);
    expect(sentLookupAnswerSchema.safeParse({ state: "sent" }).success).toBe(false);
    expect(sentLookupAnswerSchema.safeParse({ state: "sent", timestamp: 5 }).success).toBe(false);
  });
  it("contacts: account id and name only, at most 2,000; groups at most 500", () => {
    expect(contactsAnswerSchema.safeParse([{ aci: ACI, name: "Test Person" }, { aci: ACI, name: null }]).success).toBe(true);
    expect(contactsAnswerSchema.safeParse([{ aci: ACI, name: "Test Person", number: "+15550100" }]).success).toBe(false);
    expect(contactsAnswerSchema.safeParse([{ aci: ACI, name: "x".repeat(81) }]).success).toBe(false);
    expect(contactsAnswerSchema.safeParse(Array.from({ length: 2000 }, () => ({ aci: ACI, name: "a" }))).success).toBe(true);
    expect(contactsAnswerSchema.safeParse(Array.from({ length: 2001 }, () => ({ aci: ACI, name: "a" }))).success).toBe(false);
    expect(groupsAnswerSchema.safeParse(Array.from({ length: 500 }, () => ({ group_id: GROUP, name: "Alpha Co", member_count: 3 }))).success).toBe(true);
    expect(groupsAnswerSchema.safeParse(Array.from({ length: 501 }, () => ({ group_id: GROUP, name: "Alpha Co", member_count: 3 }))).success).toBe(false);
  });
  it("unlink-local and health", () => {
    expect(unlinkLocalAnswerSchema.safeParse({ state: "removed" }).success).toBe(true);
    const health = {
      relay_version: "0.1.0",
      program_version: "0.14.11",
      program_released_on: "2026-12-07",
      program_check_ok: true,
      instance_ok: true,
      accounts: [{ connection_id: CONN, state: "ok", last_event_at: null }],
      queue: { pending: 0, oldest_at: null, dropped_total: 0 },
    };
    expect(healthAnswerSchema.safeParse(health).success).toBe(true);
    expect(healthAnswerSchema.safeParse({ ...health, accounts: [{ connection_id: CONN, state: "ok", last_event_at: null, number: "+15550100" }] }).success).toBe(false);
    expect(healthAnswerSchema.safeParse({ ...health, program_released_on: "yesterday" }).success).toBe(false);
    const without: Record<string, unknown> = { ...health };
    delete without["instance_ok"];
    expect(healthAnswerSchema.safeParse(without).success).toBe(false); // spec 6.1: instance_ok is part of the answer
  });
});

describe("events and the webhook batch", () => {
  const message = {
    kind: "message",
    event_id: `${CONN}:${ACI}:1800000000000:message`,
    connection_id: CONN,
    conversation: { kind: "direct", aci: ACI },
    author_aci: ACI,
    author_name: "Test Person",
    sent_at: 1_800_000_000_000,
    text: "hi",
    expires_in_s: 0,
    attachment_count: 0,
    flags: { view_once: false, sticker: false, unsupported: false },
  };
  it("accepts each of the five kinds", () => {
    expect(eventSchema.safeParse(message).success).toBe(true);
    expect(eventSchema.safeParse({ ...message, kind: "sent_elsewhere", author_aci: "self", event_id: `${CONN}:self:1800000000000:sent_elsewhere` }).success).toBe(true);
    expect(eventSchema.safeParse({ kind: "edit", event_id: `${CONN}:${ACI}:1800000000001:edit`, connection_id: CONN, conversation: { kind: "group", group_id: GROUP, group_name: "Alpha Co" }, author_aci: ACI, sent_at: 1_800_000_000_001, target_sent_at: 1_800_000_000_000, text: "fixed" }).success).toBe(true);
    expect(eventSchema.safeParse({ kind: "remote_delete", event_id: `${CONN}:${ACI}:1800000000002:remote_delete`, connection_id: CONN, conversation: { kind: "direct", aci: ACI }, author_aci: ACI, sent_at: 1_800_000_000_002, target_sent_at: 1_800_000_000_000 }).success).toBe(true);
    expect(eventSchema.safeParse({ kind: "unlinked", event_id: `${CONN}:self:1800000000003:unlinked`, connection_id: CONN }).success).toBe(true);
  });
  it("refuses unknown fields, so a number or a device id cannot ride along", () => {
    expect(eventSchema.safeParse({ ...message, source_number: "+15550100" }).success).toBe(false);
    expect(eventSchema.safeParse({ ...message, conversation: { kind: "direct", aci: ACI, number: "+15550100" } }).success).toBe(false);
    expect(eventSchema.safeParse({ ...message, flags: { view_once: false, sticker: false, unsupported: false, x: 1 } }).success).toBe(false);
    expect(eventSchema.safeParse({ kind: "typing", event_id: message.event_id, connection_id: CONN }).success).toBe(false);
  });
  it("bounds: text 10,000 plus the cut line, names 80, event id as a pattern", () => {
    expect(eventSchema.safeParse({ ...message, text: "a".repeat(LIMITS.eventTextMax) + CUT_SUFFIX }).success).toBe(true);
    expect(eventSchema.safeParse({ ...message, text: "a".repeat(LIMITS.eventTextMax + CUT_SUFFIX.length + 1) }).success).toBe(false);
    expect(eventSchema.safeParse({ ...message, author_name: "n".repeat(81) }).success).toBe(false);
    expect(eventSchema.safeParse({ ...message, event_id: "x" }).success).toBe(false);
    expect(eventSchema.safeParse({ ...message, attachment_count: 101 }).success).toBe(false);
  });
  it("a batch holds 1 to 50 events", () => {
    expect(webhookBatchSchema.safeParse({ events: [] }).success).toBe(false);
    expect(webhookBatchSchema.safeParse({ events: Array.from({ length: 50 }, () => message) }).success).toBe(true);
    expect(webhookBatchSchema.safeParse({ events: Array.from({ length: 51 }, () => message) }).success).toBe(false);
    expect(webhookBatchSchema.safeParse({ events: [message], extra: 1 }).success).toBe(false);
  });
  it("the webhook answer lists accepted event ids only", () => {
    expect(webhookAnswerSchema.safeParse({ accepted: [message.event_id] }).success).toBe(true);
    expect(webhookAnswerSchema.safeParse({ accepted: ["x"] }).success).toBe(false);
  });
});
