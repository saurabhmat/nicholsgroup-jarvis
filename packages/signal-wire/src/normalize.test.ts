import { describe, expect, it } from "vitest";
import { normalizeReceive, unlinkedEvent } from "./normalize";
import { CUT_SUFFIX, LIMITS, eventSchema } from "./schemas";

const CONN = "11111111-1111-4111-8111-111111111111";
const PERSON = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const GROUP = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/AbCdE=";
const TS = 1_800_000_000_000;
const NUMBER = "+15550142";

const envelope = (extra: Record<string, unknown>) => ({
  source: NUMBER,
  sourceNumber: NUMBER,
  sourceUuid: PERSON,
  sourceName: "Test Person",
  sourceDevice: 3,
  timestamp: TS,
  serverReceivedTimestamp: TS + 5,
  isUnidentifiedSender: false,
  ...extra,
});
const note = (env: Record<string, unknown>) => ({ jsonrpc: "2.0", method: "receive", params: { envelope: env, account: NUMBER } });
const data = (extra: Record<string, unknown> = {}) => ({ timestamp: TS, message: "hello", expiresInSeconds: 0, viewOnce: false, mentions: [], attachments: [], contacts: [], ...extra });

describe("incoming data messages", () => {
  it("a direct message becomes one message event", () => {
    const [e, ...rest] = normalizeReceive(note(envelope({ dataMessage: data() })), CONN);
    expect(rest).toEqual([]);
    expect(e).toEqual({
      kind: "message",
      event_id: `${CONN}:${PERSON}:${TS}:message`,
      connection_id: CONN,
      conversation: { kind: "direct", aci: PERSON },
      author_aci: PERSON,
      author_name: "Test Person",
      sent_at: TS,
      text: "hello",
      expires_in_s: 0,
      attachment_count: 0,
      flags: { view_once: false, sticker: false, unsupported: false },
    });
  });

  it("reads the envelope in manual-subscription form (params.result) and bare", () => {
    const env = envelope({ dataMessage: data() });
    expect(normalizeReceive({ method: "receive", params: { subscription: 0, result: { envelope: env } } }, CONN)).toHaveLength(1);
    expect(normalizeReceive({ envelope: env }, CONN)).toHaveLength(1);
  });

  it("a group message carries the group id and name (groupInfo.groupId, groupInfo.groupName)", () => {
    const [e] = normalizeReceive(note(envelope({ dataMessage: data({ groupInfo: { groupId: GROUP, groupName: "Alpha Co", revision: 4, type: "DELIVER" } }) })), CONN);
    expect(e?.kind).toBe("message");
    expect(e && "conversation" in e ? e.conversation : null).toEqual({ kind: "group", group_id: GROUP, group_name: "Alpha Co" });
  });

  it("a group message without a name has no group_name; a malformed group id drops the message", () => {
    const [e] = normalizeReceive(note(envelope({ dataMessage: data({ groupInfo: { groupId: GROUP, groupName: "  ", type: "DELIVER" } }) })), CONN);
    expect(e && "conversation" in e ? e.conversation : null).toEqual({ kind: "group", group_id: GROUP });
    expect(normalizeReceive(note(envelope({ dataMessage: data({ groupInfo: { groupId: "bad id!", groupName: "x" } }) })), CONN)).toEqual([]);
  });

  it("cuts the text at 10,000 characters and adds the cut line; cuts the name at 80", () => {
    const [e] = normalizeReceive(note(envelope({ sourceName: "n".repeat(200), dataMessage: data({ message: "a".repeat(50_000) }) })), CONN);
    expect(e?.kind === "message" && e.text).toBe("a".repeat(LIMITS.eventTextMax) + CUT_SUFFIX);
    expect(e?.kind === "message" && e.author_name).toBe("n".repeat(80));
  });

  it("does not split a surrogate pair when cutting", () => {
    const text = `${"a".repeat(LIMITS.eventTextMax - 1)}\u{1F600}more`;
    const [e] = normalizeReceive(note(envelope({ dataMessage: data({ message: text }) })), CONN);
    expect(e?.kind === "message" && e.text).toBe("a".repeat(LIMITS.eventTextMax - 1) + CUT_SUFFIX);
  });

  it("keeps the disappearing timer and counts attachments, without any attachment detail", () => {
    const [e] = normalizeReceive(note(envelope({ dataMessage: data({ expiresInSeconds: 60, attachments: [{ contentType: "image/png", filename: "secret-name.png", id: "att-1", size: 5 }, { id: "att-2" }] }) })), CONN);
    expect(e?.kind === "message" && [e.expires_in_s, e.attachment_count]).toEqual([60, 2]);
    expect(JSON.stringify(e)).not.toMatch(/secret-name|att-1|image\/png/);
  });

  it("an attachment-only message has null text; a sticker has null text and the flag", () => {
    const [a] = normalizeReceive(note(envelope({ dataMessage: data({ message: null, attachments: [{ id: "x" }] }) })), CONN);
    expect(a?.kind === "message" && [a.text, a.attachment_count]).toEqual([null, 1]);
    const [s] = normalizeReceive(note(envelope({ dataMessage: data({ message: null, sticker: { packId: "p", stickerId: 1 } }) })), CONN);
    expect(s?.kind === "message" && [s.text, s.flags.sticker]).toEqual([null, true]);
  });

  it("view-once: text is null, the flag is set, and the text is nowhere in the output", () => {
    const VIEW_ONCE_CANARY = "view-once-canary-text";
    const [e] = normalizeReceive(note(envelope({ dataMessage: data({ message: VIEW_ONCE_CANARY, viewOnce: true, attachments: [{ id: "x" }] }) })), CONN);
    expect(e?.kind === "message" && [e.text, e.flags.view_once]).toEqual([null, true]);
    expect(JSON.stringify(e)).not.toContain(VIEW_ONCE_CANARY);
    // also when the view-once message carries no attachment
    const [e2] = normalizeReceive(note(envelope({ dataMessage: data({ message: VIEW_ONCE_CANARY, viewOnce: true }) })), CONN);
    expect(JSON.stringify(e2)).not.toContain(VIEW_ONCE_CANARY);
    expect(e2?.kind === "message" && e2.flags.view_once).toBe(true);
  });

  it("a poll, a payment or a contact card without text is flagged unsupported; with text it is just text", () => {
    const [p] = normalizeReceive(note(envelope({ dataMessage: data({ message: null, pollCreate: { question: "q" } }) })), CONN);
    expect(p?.kind === "message" && [p.text, p.flags.unsupported]).toEqual([null, true]);
    const [c] = normalizeReceive(note(envelope({ dataMessage: data({ message: null, contacts: [{ name: { display: "x" } }] }) })), CONN);
    expect(c?.kind === "message" && c.flags.unsupported).toBe(true);
    const [t] = normalizeReceive(note(envelope({ dataMessage: data({ message: "see card", contacts: [{ name: { display: "x" } }] }) })), CONN);
    expect(t?.kind === "message" && [t.text, t.flags.unsupported]).toEqual(["see card", false]);
  });

  it("mentions, quotes and previews are not forwarded (only the text)", () => {
    const [e] = normalizeReceive(note(envelope({ dataMessage: data({ mentions: [{ uuid: OTHER, start: 0, length: 1 }], quote: { id: 5, authorUuid: OTHER, text: "quoted-canary" }, previews: [{ url: "https://example.test/p", title: "preview-canary" }] }) })), CONN);
    const json = JSON.stringify(e);
    expect(json).not.toMatch(new RegExp(`${OTHER}|quoted-canary|preview-canary|example\\.test`));
  });
});

describe("sync copy, edit, delete", () => {
  it("a sync sent message becomes sent_elsewhere with author self, the conversation from destinationUuid", () => {
    const sent = { destination: NUMBER, destinationNumber: NUMBER, destinationUuid: OTHER, ...data({ message: "from my phone" }) };
    const [e] = normalizeReceive(note(envelope({ syncMessage: { sentMessage: sent } })), CONN);
    expect(e).toMatchObject({ kind: "sent_elsewhere", author_aci: "self", author_name: null, text: "from my phone", conversation: { kind: "direct", aci: OTHER }, event_id: `${CONN}:self:${TS}:sent_elsewhere` });
  });

  it("a sync sent message to a group uses the group", () => {
    const sent = { destinationUuid: null, ...data({ groupInfo: { groupId: GROUP, groupName: "Alpha Co", type: "DELIVER" } }) };
    const [e] = normalizeReceive(note(envelope({ syncMessage: { sentMessage: sent } })), CONN);
    expect(e && "conversation" in e ? e.conversation : null).toEqual({ kind: "group", group_id: GROUP, group_name: "Alpha Co" });
  });

  it("a sync copy without a destination (a note to self, a number-only contact) is dropped", () => {
    expect(normalizeReceive(note(envelope({ syncMessage: { sentMessage: { destinationNumber: NUMBER, ...data() } } })), CONN)).toEqual([]);
  });

  it("view-once in a sync copy has no text either", () => {
    const [e] = normalizeReceive(note(envelope({ syncMessage: { sentMessage: { destinationUuid: OTHER, ...data({ message: "vo-sync-canary", viewOnce: true }) } } })), CONN);
    expect(JSON.stringify(e)).not.toContain("vo-sync-canary");
  });

  it("other sync messages (read marks, contacts, blocked lists) are dropped", () => {
    for (const sync of [{ readMessages: [{ sender: NUMBER, timestamp: TS }] }, { type: "CONTACTS_SYNC" }, { blockedNumbers: [NUMBER] }, { sentStoryMessage: {} }]) {
      expect(normalizeReceive(note(envelope({ syncMessage: sync })), CONN)).toEqual([]);
    }
  });

  it("an edit (envelope.editMessage) becomes an edit event with the target and the new text", () => {
    const [e] = normalizeReceive(note(envelope({ timestamp: TS + 10, editMessage: { targetSentTimestamp: TS, dataMessage: data({ timestamp: TS + 10, message: "fixed text" }) } })), CONN);
    expect(e).toEqual({ kind: "edit", event_id: `${CONN}:${PERSON}:${TS + 10}:edit`, connection_id: CONN, conversation: { kind: "direct", aci: PERSON }, author_aci: PERSON, sent_at: TS + 10, target_sent_at: TS, text: "fixed text" });
  });

  it("an edit made on the person's own phone (sync sent edit) has author self", () => {
    const sent = { destinationUuid: OTHER, editMessage: { targetSentTimestamp: TS, dataMessage: data({ timestamp: TS + 20, message: "mine, fixed" }) } };
    const [e] = normalizeReceive(note(envelope({ syncMessage: { sentMessage: sent } })), CONN);
    expect(e).toMatchObject({ kind: "edit", author_aci: "self", target_sent_at: TS, text: "mine, fixed", conversation: { kind: "direct", aci: OTHER } });
  });

  it("an edit without text or target is dropped", () => {
    expect(normalizeReceive(note(envelope({ editMessage: { targetSentTimestamp: TS, dataMessage: data({ message: null }) } })), CONN)).toEqual([]);
    expect(normalizeReceive(note(envelope({ editMessage: { dataMessage: data() } })), CONN)).toEqual([]);
  });

  it("delete for everyone (dataMessage.remoteDelete) becomes remote_delete with the target only", () => {
    const [e] = normalizeReceive(note(envelope({ timestamp: TS + 30, dataMessage: { timestamp: TS + 30, remoteDelete: { targetTimestamp: TS, timestamp: TS } } })), CONN);
    expect(e).toEqual({ kind: "remote_delete", event_id: `${CONN}:${PERSON}:${TS + 30}:remote_delete`, connection_id: CONN, conversation: { kind: "direct", aci: PERSON }, author_aci: PERSON, sent_at: TS + 30, target_sent_at: TS });
  });

  it("a delete made on the person's own phone is remote_delete with author self", () => {
    const [e] = normalizeReceive(note(envelope({ syncMessage: { sentMessage: { destinationUuid: OTHER, timestamp: TS + 40, remoteDelete: { targetTimestamp: TS } } } })), CONN);
    expect(e).toMatchObject({ kind: "remote_delete", author_aci: "self", target_sent_at: TS });
  });
});

describe("everything section 6.2 drops, and the never-throw rule", () => {
  it("drops receipts, typing, reactions, stories, calls", () => {
    const dropped = [
      envelope({ receiptMessage: { when: TS, isDelivery: true, isRead: false, isViewed: false, timestamps: [TS] } }),
      envelope({ typingMessage: { action: "STARTED", timestamp: TS } }),
      envelope({ dataMessage: data({ message: null, reaction: { emoji: "x", targetAuthor: PERSON, targetSentTimestamp: TS, isRemove: false } }) }),
      envelope({ storyMessage: { textAttachment: { text: "story" } } }),
      envelope({ callMessage: { offerMessage: {} } }),
    ];
    for (const env of dropped) expect(normalizeReceive(note(env), CONN)).toEqual([]);
  });

  it("drops a reaction even when it carries text", () => {
    expect(normalizeReceive(note(envelope({ dataMessage: data({ reaction: { emoji: "x" } }) })), CONN)).toEqual([]);
  });

  it("drops timer changes, session and profile-key housekeeping and group updates without text", () => {
    for (const extra of [{ message: null, isExpirationUpdate: true }, { message: null, isEndSession: true }, { message: null, isProfileKeyUpdate: true }, { message: null, groupInfo: { groupId: GROUP, groupName: "Alpha Co", type: "UPDATE" } }, { message: "" }, { message: "   " }]) {
      expect(normalizeReceive(note(envelope({ dataMessage: data(extra) })), CONN)).toEqual([]);
    }
  });

  it("drops a sender without an account id (a number is never used as an id)", () => {
    expect(normalizeReceive(note(envelope({ sourceUuid: null, dataMessage: data() })), CONN)).toEqual([]);
    expect(normalizeReceive(note(envelope({ sourceUuid: "not-a-uuid", dataMessage: data() })), CONN)).toEqual([]);
  });

  it("drops an unknown envelope kind and unknown fields without throwing", () => {
    expect(normalizeReceive(note(envelope({ futureMessage: { x: 1 } })), CONN)).toEqual([]);
    const [e] = normalizeReceive(note(envelope({ futureField: "x", dataMessage: data({ futureField: { number: NUMBER } }) })), CONN);
    expect(JSON.stringify(e)).not.toContain(NUMBER);
  });

  it("never throws on junk, and never puts the input in the output", () => {
    const junk: unknown[] = [null, undefined, 5, "text", [], {}, { params: null }, { params: { envelope: "x" } }, { params: { envelope: { dataMessage: 5 } } }, note(envelope({ dataMessage: { timestamp: "x", message: 5 } })), note(envelope({ timestamp: -1, dataMessage: { message: "a" } })), note(envelope({ dataMessage: data({ attachments: "no", expiresInSeconds: "no", groupInfo: 5 }) }))];
    for (const j of junk) expect(() => normalizeReceive(j, CONN)).not.toThrow();
    expect(normalizeReceive(note(envelope({ dataMessage: data() })), "not-a-uuid")).toEqual([]);
    const cyc: Record<string, unknown> = {};
    cyc["self"] = cyc;
    expect(() => normalizeReceive(cyc, CONN)).not.toThrow();
  });

  it("clamps an invalid disappearing timer to 0", () => {
    const [e] = normalizeReceive(note(envelope({ dataMessage: data({ expiresInSeconds: 99_999_999_999 }) })), CONN);
    expect(e?.kind === "message" && e.expires_in_s).toBe(0);
  });

  it("the account field of the notification is not read or copied", () => {
    const ACCOUNT_CANARY = "99999999-9999-4999-8999-999999999999";
    const n = { method: "receive", params: { account: ACCOUNT_CANARY, envelope: envelope({ dataMessage: data() }) } };
    expect(JSON.stringify(normalizeReceive(n, CONN))).not.toContain(ACCOUNT_CANARY);
  });
});

describe("unlinked", () => {
  it("builds the event from the connection id and the time the relay noticed", () => {
    expect(unlinkedEvent(CONN, TS)).toEqual({ kind: "unlinked", event_id: `${CONN}:self:${TS}:unlinked`, connection_id: CONN });
    expect(unlinkedEvent("x", TS)).toBeUndefined();
  });
});

describe("canary: a canary text, name, number and account id reach only the allowed fields", () => {
  const CANARY_TEXT = "canary-text-7f3a";
  const CANARY_NAME = "Canary Name 7f3a";
  const CANARY_NUMBER = "+15550177";
  const CANARY_ACI = "7f3a7f3a-7f3a-47f3-87f3-7f3a7f3a7f3a";
  const CANARY_GROUP_NAME = "Canary Group 7f3a";

  const collect = (value: unknown, path: string, out: Map<string, string[]>) => {
    if (typeof value === "string") {
      for (const c of [CANARY_TEXT, CANARY_NAME, CANARY_NUMBER, CANARY_ACI, CANARY_GROUP_NAME]) if (value.includes(c)) out.set(c, [...(out.get(c) ?? []), path]);
    } else if (Array.isArray(value)) value.forEach((v, i) => collect(v, `${path}[${i}]`, out));
    else if (typeof value === "object" && value !== null) for (const [k, v] of Object.entries(value)) collect(v, path === "" ? k : `${path}.${k}`, out);
  };

  it("an incoming group message: text in text, name in author_name, group name in conversation.group_name, account id in author_aci; the number nowhere", () => {
    const env = envelope({
      source: CANARY_NUMBER,
      sourceNumber: CANARY_NUMBER,
      sourceUuid: CANARY_ACI,
      sourceName: CANARY_NAME,
      dataMessage: data({ message: CANARY_TEXT, groupInfo: { groupId: GROUP, groupName: CANARY_GROUP_NAME, type: "DELIVER" }, mentions: [{ number: CANARY_NUMBER, name: CANARY_NAME }], quote: { author: CANARY_NUMBER, text: CANARY_TEXT } }),
    });
    const events = normalizeReceive({ method: "receive", params: { account: CANARY_NUMBER, envelope: env } }, CONN);
    expect(events).toHaveLength(1);
    const found = new Map<string, string[]>();
    collect(events, "", found);
    expect(found.get(CANARY_TEXT)).toEqual(["[0].text"]);
    expect(found.get(CANARY_NAME)).toEqual(["[0].author_name"]);
    expect(found.get(CANARY_GROUP_NAME)).toEqual(["[0].conversation.group_name"]);
    expect(new Set(found.get(CANARY_ACI))).toEqual(new Set(["[0].author_aci", "[0].event_id"]));
    expect(found.has(CANARY_NUMBER)).toBe(false);
    expect(eventSchema.safeParse(events[0]).success).toBe(true);
  });

  it("a sync copy and an edit: the number never appears; ids only in their fields", () => {
    const sent = { destination: CANARY_NUMBER, destinationNumber: CANARY_NUMBER, destinationUuid: CANARY_ACI, ...data({ message: CANARY_TEXT }) };
    const events = [
      ...normalizeReceive(note(envelope({ sourceNumber: CANARY_NUMBER, syncMessage: { sentMessage: sent } })), CONN),
      ...normalizeReceive(note(envelope({ sourceNumber: CANARY_NUMBER, sourceName: CANARY_NAME, editMessage: { targetSentTimestamp: TS, dataMessage: data({ message: CANARY_TEXT }) } })), CONN),
    ];
    expect(events).toHaveLength(2);
    const found = new Map<string, string[]>();
    collect(events, "", found);
    expect(found.has(CANARY_NUMBER)).toBe(false);
    expect(found.has(CANARY_NAME)).toBe(false); // an edit event has no name field; the sync copy's author is self
    expect(found.get(CANARY_TEXT)).toEqual(["[0].text", "[1].text"]);
    expect(new Set(found.get(CANARY_ACI))).toEqual(new Set(["[0].conversation.aci"]));
  });
});
