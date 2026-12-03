// The approvals-only Microsoft email write path (T-262 Save as draft, T-263 Send; spec §17 tests 20, 21, 23) over the REAL guard, token manager, Graph read client and
// write client, against the fake Graph mailbox (MSW, ../testing/msw/microsoft/mail-write.ts). Synthetic data only; no live call (rule 10). Every refusal is proved with
// the fake's own request log and the Vault twin's token-read counter, not only with the thrown error.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FORWARD_MAX_CHARS, FORWARD_NOT_FORWARDABLE_MESSAGE, FORWARD_READ_FAILED_MESSAGE, FORWARD_SOURCE_GONE_MESSAGE, FORWARD_TOO_LONG_MESSAGE } from "../comms/forward-compose";
import { ConnectorError } from "../contract/errors";
import { computePayloadSha256 } from "../contract/writer";
import { RateLimiter } from "../http/rate-limit";
import { createMicrosoftHarness, HARNESS_OWNER, TENANT_A } from "../testing/microsoft-harness";
import { useMockServer } from "../testing/msw/index";
import { createFakeMicrosoft } from "../testing/msw/microsoft/handlers";
import { createFakeMailWrite } from "../testing/msw/microsoft/mail-write";
import { createConnectorLogger, type LogEntry } from "../log/index";
import { DRAFT_CHANGED_MESSAGE, DRAFT_EXISTS_MESSAGE, createMicrosoftEmailWriter, MICROSOFT_WRITE_NOT_GRANTED_MESSAGE, NOT_IN_MAILBOX_MESSAGE, OUTCOME_UNKNOWN_MESSAGE, VERIFICATION_MISMATCH_MESSAGE, type MicrosoftEmailApprovedAction } from "./email-writer";
import { GRAPH_MAIL_WRITE_FEATURE, PORTAL_MARKER_PROPERTY_ID } from "./constants";
import { createGraphWriteClient } from "./write-client";

const MAIL_DOMAIN = "pubkgroup.example.test";
const MAILBOX = `exec@${MAIL_DOMAIN}`;
const CONV = "AAQkSyntheticConversation-C=";
const PARENT = "AAMkSyntheticParent-1=";
/** The first element, or a failed test (no non-null assertion). */
function at<T>(list: readonly T[], i = 0): T {
  const v = list[i];
  if (v === undefined) throw new Error(`no element ${String(i)}`);
  return v;
}
const BODY_CANARY = "synthetic-outgoing-body-canary-71e3-not-real";

const fake = createFakeMicrosoft();
const write = createFakeMailWrite(fake);
useMockServer(...fake.handlers, ...write.handlers);
afterEach(() => RateLimiter.resetForTests());

function setup(over: { features?: Record<string, boolean>; owner?: string | null; claimOpen?: boolean; domains?: string[]; providers?: ("google" | "microsoft")[]; sentPauses?: number[] } = {}) {
  write.reset();
  const h = createMicrosoftHarness({ fake, lanes: { PKG: { providers: over.providers ?? ["microsoft"], microsoft: { tenantIds: [TENANT_A] }, domains: over.domains ?? [MAIL_DOMAIN] } } });
  const made = h.connect("PKG", MAILBOX);
  made.row.features = over.features ?? { [GRAPH_MAIL_WRITE_FEATURE]: true };
  made.row.owner_user_id = over.owner === undefined ? HARNESS_OWNER : over.owner;
  write.seed(made.account, { id: PARENT, conversationId: CONV, subject: "Board deck", from: "dana@sender.example.test" });
  let t = Date.now();
  const sleeps: number[] = [];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
    t += ms;
  };
  const events: LogEntry[] = [];
  const logger = createConnectorLogger({ sink: (e) => events.push(e) });
  const claimChecks: { actionId: string; hash: string; approvedBy: string }[] = [];
  const writer = createMicrosoftEmailWriter({
    guard: h.guard,
    api: h.api,
    write: createGraphWriteClient({ guard: h.guard, tokens: h.tokens, httpOptions: { sleep, now: () => t } }),
    laneConfig: h.laneConfig,
    claims: { claimOpen: async (_l, actionId, hash, approvedBy) => (claimChecks.push({ actionId, hash, approvedBy }), over.claimOpen ?? true) },
    sleep,
    logger,
    now: () => Date.parse("2026-11-22T12:00:00Z"),
    ...(over.sentPauses ? { sentRetryPausesMs: over.sentPauses } : {}),
  });
  const action = (type: "email.send" | "email.save_draft" = "email.send", compose: Record<string, unknown> = {}, approvedBy = HARNESS_OWNER): MicrosoftEmailApprovedAction => {
    const payload = { fromMailbox: MAILBOX, to: ["dana@sender.example.test"], cc: ["cc@sender.example.test"], bcc: [], subject: "Re: Board deck", bodyText: `Thanks Dana.\n${BODY_CANARY}`, ...compose };
    const base = {
      id: randomUUID(),
      lane_id: "PKG",
      connection_id: made.conn.id,
      action_type: type,
      target: { mailbox: MAILBOX, ...(compose.inReplyTo ? { thread_id: (compose.inReplyTo as { threadId: string }).threadId } : {}) },
      payload,
      payload_schema_version: 1,
    };
    return { ...base, payload_sha256: computePayloadSha256(base as never), approved_by: approvedBy } as unknown as MicrosoftEmailApprovedAction;
  };
  const reply = { inReplyTo: { threadId: CONV, messageId: PARENT } };
  const nothingCalled = () => {
    expect(write.requests, "a refused write reached Graph").toHaveLength(0);
    expect(h.stats.tokenReads, "a refused write read a token").toBe(0);
  };
  return { h, made, writer, action, reply, claimChecks, sleeps, nothingCalled, events, account: made.account, conn: made.conn };
}


describe("Save as draft (spec §17 test 20)", () => {
  it("a reply: createReply in the approved conversation, then a PATCH of exactly the approved fields with the marker; read-back verifies", async () => {
    const { writer, action, reply, conn, account, h } = setup();
    const a = action("email.save_draft", reply);
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    const drafts = write.inFolder(account, "drafts");
    expect(drafts).toHaveLength(1);
    const d = at(drafts);
    expect(d.conversationId).toBe(CONV);
    expect(d.props.get(PORTAL_MARKER_PROPERTY_ID)).toBe(a.id);
    expect(d.subject).toBe("Re: Board deck");
    expect(d.to.map((x) => x.emailAddress.address)).toEqual(["dana@sender.example.test"]);
    expect(d.cc.map((x) => x.emailAddress.address)).toEqual(["cc@sender.example.test"]);
    expect(d.bodyContent).toContain(BODY_CANARY);
    expect(d.bodyContentType).toBe("text");
    expect(write.counts).toEqual({ created: 0, replies: 1, patched: 1, sent: 0 });
    // The wire: parent read first, createReply with an empty body, the PATCH carries no header (V-19) but the marker; every request carries the ImmutableId preference.
    const mutating = write.requests.filter((q) => q.method !== "GET");
    expect(mutating.map((q) => `${q.method} ${decodeURIComponent(q.path).replace(/\/v1\.0/, "")}`)).toEqual([`POST /me/messages/${PARENT}/createReply`, `PATCH /me/messages/${d.id}`]);
    const parentRead = write.requests.findIndex((q) => q.method === "GET" && decodeURIComponent(q.path).endsWith(`/me/messages/${PARENT}`));
    expect(parentRead).toBeGreaterThanOrEqual(0);
    expect(write.requests.findIndex((q) => q.path.endsWith("/createReply"))).toBeGreaterThan(parentRead); // the parent is read first
    expect(JSON.stringify(at(mutating, 1).body)).not.toContain("internetMessageHeaders");
    expect(write.requests.every((q) => /IdType="ImmutableId"/.test(q.prefer ?? ""))).toBe(true);
    expect(write.unexpected).toEqual([]);
    await writer.verifyWrite("PKG", conn, a, r.external_id as string);
    expect(h.logs.map((l) => JSON.stringify(l)).join("\n")).not.toContain(BODY_CANARY);
  });

  it("a new message: one POST carrying the recipients, subject, body, the header (create only) and the marker", async () => {
    const { writer, action, conn, account } = setup();
    const a = action("email.save_draft");
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    const d = at(write.inFolder(account, "drafts"));
    expect(d.headers).toEqual([{ name: "X-Portal-Action-Id", value: a.id }]);
    expect(d.props.get(PORTAL_MARKER_PROPERTY_ID)).toBe(a.id);
    expect(write.counts).toEqual({ created: 1, replies: 0, patched: 0, sent: 0 });
    await writer.verifyWrite("PKG", conn, a, r.external_id as string);
  });

  it("the marker lookup before any create is exactly the documented filter on Drafts (+ $select, $top), and a second run reuses the draft: no second one", async () => {
    const { writer, action, reply, conn, account } = setup();
    const a = action("email.save_draft", reply);
    await writer.executeWrite("PKG", conn, a);
    const first = at(write.requests.filter((q) => q.path.includes("/mailFolders/drafts/messages")));
    const q = new URL(`https://x${first.search}`).searchParams;
    expect([...q.keys()].sort()).toEqual(["$filter", "$select", "$top"]);
    expect(q.get("$filter")).toBe(`singleValueExtendedProperties/Any(ep: ep/id eq '${PORTAL_MARKER_PROPERTY_ID}' and ep/value eq '${a.id}')`);
    const again = await writer.executeWrite("PKG", conn, a);
    expect(again.outcome).toBe("already_applied");
    expect(write.inFolder(account, "drafts")).toHaveLength(1);
    expect(write.counts).toMatchObject({ replies: 1, patched: 1 });
  });

  it("a reply whose parent is in another conversation is refused before createReply", async () => {
    const { writer, action, conn } = setup();
    await expect(writer.executeWrite("PKG", conn, action("email.save_draft", { inReplyTo: { threadId: "another-conversation", messageId: PARENT } }))).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(write.requests.filter((q) => q.method !== "GET")).toEqual([]);
  });

  it("createReply that fails in a way that may have been processed ends outcome_unknown, with no PATCH and no second createReply", async () => {
    const { writer, action, reply, conn } = setup();
    write.failNext("createReply", 503);
    await expect(writer.executeWrite("PKG", conn, action("email.save_draft", reply))).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
    expect(write.requests.filter((q) => q.method !== "GET")).toHaveLength(1);
  });

  it("a definite refusal (400) of the PATCH after createReply is reported as it is; nothing is repeated", async () => {
    const { writer, action, reply, conn } = setup();
    write.failNext("patch", 400);
    await expect(writer.executeWrite("PKG", conn, action("email.save_draft", reply))).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(write.counts).toMatchObject({ replies: 1, patched: 0 });
  });

  it("a PATCH that fails ambiguously is resolved by the marker (found: reused; not found: outcome_unknown)", async () => {
    const { writer, action, reply, conn } = setup();
    write.failNext("patch", 503); // nothing applied: no marker on the draft
    await expect(writer.executeWrite("PKG", conn, action("email.save_draft", reply))).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
    expect(write.counts).toMatchObject({ replies: 1, patched: 0 });
  });

  it("a Graph that returns a draft not in the approved conversation is refused before the PATCH", async () => {
    const { writer, action, conn, account } = setup();
    write.seed(account, { id: "AAMkOther=", conversationId: CONV });
    // the fake's createReply copies the parent's conversation; ask for a thread the parent is not in via a parent in another conversation
    write.seed(account, { id: "AAMkParent2=", conversationId: "conv-2" });
    await expect(writer.executeWrite("PKG", conn, action("email.save_draft", { inReplyTo: { threadId: CONV, messageId: "AAMkParent2=" } }))).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(write.counts.replies).toBe(0);
  });
});

describe("Send (spec §17 test 21)", () => {
  it("creates the marked draft, sends it once, finds the sent copy by the marker and verifies it", async () => {
    const { writer, action, reply, conn, account } = setup();
    const a = action("email.send", reply);
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    expect(write.counts).toMatchObject({ replies: 1, patched: 1, sent: 1 });
    const sent = write.inFolder(account, "sentitems");
    expect(sent).toHaveLength(1);
    expect(write.inFolder(account, "drafts")).toHaveLength(0);
    expect(r.external_id).toBe(at(sent).id);
    await writer.verifyWrite("PKG", conn, a, r.external_id as string);
    expect(write.unexpected).toEqual([]);
  });

  it("the sent copy that is not in Sent Items at once is found with bounded retries", async () => {
    const { writer, action, conn, sleeps } = setup();
    write.sentLag = 2;
    const a = action("email.send");
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    expect(sleeps.filter((s) => s === 1000 || s === 2000).length).toBeGreaterThan(0);
    expect(write.counts.sent).toBe(1);
  });

  it("never assumes an id: the message id changes on send and the read-back still finds the copy by the marker", async () => {
    const { writer, action, conn, account } = setup();
    write.idChangesOnSend = true;
    const a = action("email.send");
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.external_id).toBe(at(write.inFolder(account, "sentitems")).id);
    await writer.verifyWrite("PKG", conn, a, "a-stale-draft-id");
    expect(write.counts.sent).toBe(1);
  });

  it("a fake that crashes AFTER accepting the send: the marker copy is found in Sent Items, already_applied, sent exactly once", async () => {
    const { writer, action, reply, conn, account } = setup();
    write.faultAfterSend = "crashAfterSend";
    const a = action("email.send", reply);
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("already_applied");
    expect(r.external_id).toBe(at(write.inFolder(account, "sentitems")).id);
    expect(write.counts.sent).toBe(1);
    // the send POST was made exactly once (never retried by the client)
    expect(write.requests.filter((q) => q.method === "POST" && q.path.endsWith("/send"))).toHaveLength(1);
  });

  it("a 503 after the send was applied is resolved the same way", async () => {
    const { writer, action, conn } = setup();
    write.faultAfterSend = "serverErrorAfterSend";
    const r = await writer.executeWrite("PKG", conn, action("email.send"));
    expect(r.outcome).toBe("already_applied");
    expect(write.counts.sent).toBe(1);
  });

  it("crash after accepting with no marker copy found twice: outcome_unknown; the recovery lookup (findWrite) finds the copy later and it verifies; nothing is sent again", async () => {
    const { writer, action, conn } = setup();
    write.faultAfterSend = "crashAfterSend";
    write.sentLag = 2; // the sent copy is hidden for the two lookups after the failure
    const a = action("email.send");
    await expect(writer.executeWrite("PKG", conn, a)).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
    expect(write.counts.sent).toBe(1);
    const found = await writer.findWrite("PKG", conn, a);
    expect(found).toHaveLength(1);
    await writer.verifyWrite("PKG", conn, a, found[0] as string);
    expect(write.counts.sent).toBe(1);
  });

  it("a send that fails before Graph applied it (503) and finds no copy: outcome_unknown, nothing sent, never a second POST of the send", async () => {
    const { writer, action, conn } = setup();
    write.failNext("send", 503);
    await expect(writer.executeWrite("PKG", conn, action("email.send"))).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
    expect(write.counts.sent).toBe(0);
    expect(write.requests.filter((q) => q.path.endsWith("/send"))).toHaveLength(1);
  });

  it("a definite refusal of the send (403) is reported as it is, with no marker lookup loop", async () => {
    const { writer, action, conn } = setup();
    write.failNext("send", 403);
    await expect(writer.executeWrite("PKG", conn, action("email.send"))).rejects.toMatchObject({ info: { kind: "forbidden" } });
    expect(write.counts.sent).toBe(0);
  });

  it("a second execution after a completed send finds the sent copy: nothing is created or sent again", async () => {
    const { writer, action, conn } = setup();
    const a = action("email.send");
    await writer.executeWrite("PKG", conn, a);
    const before = { ...write.counts };
    const again = await writer.executeWrite("PKG", conn, a);
    expect(again.outcome).toBe("already_applied");
    expect(write.counts).toEqual(before);
  });

  it("a marked draft found in Drafts BEFORE this run created one is never sent (a person is told to look): nothing is created, nothing is sent", async () => {
    const { writer, action, conn, account } = setup();
    const a = action("email.send");
    write.failNext("send", 403);
    await expect(writer.executeWrite("PKG", conn, a)).rejects.toMatchObject({ info: { kind: "forbidden" } });
    const before = { ...write.counts };
    await expect(writer.executeWrite("PKG", conn, a)).rejects.toMatchObject({ info: { message: DRAFT_EXISTS_MESSAGE } });
    expect(write.counts).toEqual(before);
    expect(write.inFolder(account, "drafts")).toHaveLength(1);
    expect(write.counts.sent).toBe(0);
  });

  it("an inbound or forged message carrying our marker (another sender, in Sent Items) never counts as our send", async () => {
    const { writer, action, conn, account } = setup();
    const a = action("email.send");
    const forged = write.seed(account, { id: "AAMkForged=", conversationId: "x", folder: "sentitems", from: "attacker@sender.example.test" });
    forged.props.set(PORTAL_MARKER_PROPERTY_ID, a.id);
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    expect(write.counts.sent).toBe(1);
  });
});

describe("refusals before any Graph request or token read (spec §17 test 23)", () => {
  it("a connection without graph_mail_write: the reconnect message, nothing called", async () => {
    const { writer, action, conn, nothingCalled } = setup({ features: {} });
    await expect(writer.executeWrite("PKG", conn, action())).rejects.toMatchObject({ info: { kind: "forbidden", message: MICROSOFT_WRITE_NOT_GRANTED_MESSAGE } });
    expect(MICROSOFT_WRITE_NOT_GRANTED_MESSAGE).toBe("Sending isn't enabled for this mailbox yet. Reconnect Microsoft with send permission in Settings");
    nothingCalled();
  });

  it("every other precondition", async () => {
    const t = setup();
    const a = action2(t);
    const cases: [string, () => Promise<unknown>][] = [
      ["payload changed after approval", () => t.writer.executeWrite("PKG", t.conn, { ...a, payload: { ...a.payload, subject: "Changed" } } as never)],
      ["sender is not the mailbox", () => t.writer.executeWrite("PKG", t.conn, t.action("email.send", { fromMailbox: "someone@pubkgroup.example.test" }))],
      ["target is another mailbox", () => t.writer.executeWrite("PKG", t.conn, { ...a, target: { mailbox: "other@pubkgroup.example.test" } } as never)],
      ["an approver who is not the owner (T-247)", () => t.writer.executeWrite("PKG", t.conn, t.action("email.send", {}, "00000000-0000-4000-8000-0000000000ff"))],
      ["another lane on the action", () => t.writer.executeWrite("PKG", t.conn, { ...a, lane_id: "APK" } as never)],
      ["another connection on the action", () => t.writer.executeWrite("PKG", t.conn, { ...a, connection_id: randomUUID() } as never)],
      ["an unsupported type", () => t.writer.executeWrite("PKG", t.conn, { ...a, action_type: "email.delete" } as never)],
      ["no approver", () => t.writer.executeWrite("PKG", t.conn, { ...a, approved_by: "" } as never)],
      ["a forged copy of the connection", () => t.writer.executeWrite("PKG", { ...t.conn } as never, a)],
    ];
    for (const [name, run] of cases) await expect(run(), name).rejects.toBeInstanceOf(ConnectorError);
    t.nothingCalled();
  });

  it("a row with no owner, a domain not allowed for the lane, an unclaimed action: refused, nothing called", async () => {
    const noOwner = setup({ owner: null });
    await expect(noOwner.writer.executeWrite("PKG", noOwner.conn, noOwner.action())).rejects.toMatchObject({ info: { kind: "forbidden" } });
    noOwner.nothingCalled();
    const wrongDomain = setup({ domains: ["another.example.test"] });
    await expect(wrongDomain.writer.executeWrite("PKG", wrongDomain.conn, wrongDomain.action())).rejects.toBeInstanceOf(ConnectorError);
    wrongDomain.nothingCalled();
    const unclaimed = setup({ claimOpen: false });
    await expect(unclaimed.writer.executeWrite("PKG", unclaimed.conn, unclaimed.action())).rejects.toMatchObject({ info: { kind: "forbidden" } });
    unclaimed.nothingCalled();
  });

  it("Microsoft no longer enabled for the lane: connection_unavailable, nothing called", async () => {
    const t = setup({ providers: ["google"] });
    await expect(t.writer.executeWrite("PKG", t.conn, t.action())).rejects.toMatchObject({ info: { kind: "connection_unavailable" } });
    t.nothingCalled();
  });

  it("a Google connection is refused", async () => {
    const t = setup();
    await expect(t.writer.executeWrite("PKG", { ...t.conn, provider: "google" } as never, t.action())).rejects.toBeInstanceOf(ConnectorError);
    t.nothingCalled();
  });

  it("the claim check runs with the action id, its hash and the approver", async () => {
    const { writer, action, conn, claimChecks } = setup();
    const a = action();
    await writer.executeWrite("PKG", conn, a);
    expect(claimChecks).toEqual([{ actionId: a.id, hash: a.payload_sha256, approvedBy: HARNESS_OWNER }]);
  });
});
const action2 = (t: ReturnType<typeof setup>) => t.action();

describe("read-back (verifyWrite) and recovery (findWrite)", () => {
  it("a sent copy with other recipients, a draft that became a sent item, or another subject is a mismatch", async () => {
    const { writer, action, conn, account } = setup();
    const a = action("email.send");
    await writer.executeWrite("PKG", conn, a);
    const copy = at(write.inFolder(account, "sentitems"));
    await writer.verifyWrite("PKG", conn, a, copy.id);
    copy.to = [{ emailAddress: { address: "someone-else@sender.example.test" } }];
    await expect(writer.verifyWrite("PKG", conn, a, copy.id)).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
    copy.to = [{ emailAddress: { address: "dana@sender.example.test" } }];
    copy.subject = "Different";
    await expect(writer.verifyWrite("PKG", conn, a, copy.id)).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
    copy.subject = "Re: Board deck";
    copy.bcc = [{ emailAddress: { address: "hidden@sender.example.test" } }];
    await expect(writer.verifyWrite("PKG", conn, a, copy.id)).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
  });

  it("a reply sent into another conversation is a mismatch", async () => {
    const { writer, action, reply, conn, account } = setup();
    const a = action("email.send", reply);
    await writer.executeWrite("PKG", conn, a);
    at(write.inFolder(account, "sentitems")).conversationId = "elsewhere";
    await expect(writer.verifyWrite("PKG", conn, a, "x")).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
  });

  it("no copy carrying the marker: not found (never a mismatch, never an assumed id)", async () => {
    const { writer, action, conn } = setup({ sentPauses: [] });
    await expect(writer.verifyWrite("PKG", conn, action("email.send"), "AAMkParent=")).rejects.toMatchObject({ info: { kind: "not_found", message: NOT_IN_MAILBOX_MESSAGE } });
  });

  it("findWrite finds the lost send or draft with zero writes and no claim check; an empty list when none", async () => {
    const t = setup();
    const send = t.action("email.send");
    expect(await t.writer.findWrite("PKG", t.conn, send)).toEqual([]);
    await t.writer.executeWrite("PKG", t.conn, send);
    const claims = t.claimChecks.length;
    const requests = write.requests.length;
    expect(await t.writer.findWrite("PKG", t.conn, send)).toHaveLength(1);
    expect(write.requests.slice(requests).every((q) => q.method === "GET")).toBe(true);
    expect(t.claimChecks.length).toBe(claims);
    const draft = t.action("email.save_draft");
    await t.writer.executeWrite("PKG", t.conn, draft);
    expect(await t.writer.findWrite("PKG", t.conn, draft)).toHaveLength(1);
  });

  it("findWrite runs the same checks as the write path (tampered payload, feature missing)", async () => {
    const t = setup();
    const a = t.action("email.send");
    await expect(t.writer.findWrite("PKG", t.conn, { ...a, payload: { ...a.payload, subject: "x" } } as never)).rejects.toBeInstanceOf(ConnectorError);
    const ng = setup({ features: {} });
    await expect(ng.writer.findWrite("PKG", ng.conn, ng.action())).rejects.toMatchObject({ info: { kind: "forbidden" } });
    ng.nothingCalled();
  });
});

describe("logs and errors never carry the message, the recipients or a token", () => {
  it("after a failed send and a successful one", async () => {
    const { writer, action, conn, h } = setup();
    write.failNext("send", 403);
    const err = await writer.executeWrite("PKG", conn, action("email.send")).catch((e: unknown) => e);
    expect(JSON.stringify(err)).not.toContain(BODY_CANARY);
    const text = JSON.stringify([h.logs, h.apiErrors]);
    expect(text).not.toContain(BODY_CANARY);
    expect(text).not.toContain("dana@sender.example.test");
    expect(text).not.toContain(at([...fake.accounts.values()]).refreshToken);
  });
});


// ---------------------------------------------------------------------------------------------------------------------------------------------
// Review round (T-262/T-263): planted drafts, the full check after recovery, a lagging sent copy, Bcc, the closed claim, the logger.
const plant = (t: ReturnType<typeof setup>, a: MicrosoftEmailApprovedAction, over: Record<string, unknown> = {}) => {
  const payload = a.payload as { to: string[]; cc: string[]; subject: string; bodyText: string };
  const m = write.seed(t.account, {
    id: `AAMkPlanted-${a.id}=`, conversationId: "conv-planted", folder: "drafts", isDraft: true, from: MAILBOX, subject: payload.subject,
    to: payload.to.map((address) => ({ emailAddress: { address } })), cc: payload.cc.map((address) => ({ emailAddress: { address } })),
    bodyContent: payload.bodyText, bodyContentType: "text", hasAttachments: false, replyTo: [], ...over,
  });
  m.props.set(PORTAL_MARKER_PROPERTY_ID, a.id);
  return m;
};
const PLANTS: [string, Record<string, unknown>][] = [
  ["an attachment", { hasAttachments: true }],
  ["a changed Reply-To", { replyTo: [{ emailAddress: { address: "elsewhere@sender.example.test" } }] }],
  ["an HTML body that renders to the same text", { bodyContentType: "html", bodyContent: `<p>Thanks Dana.</p><p>${BODY_CANARY}</p>` }],
  ["another body text", { bodyContent: "Different words" }],
  ["another recipient", { to: [{ emailAddress: { address: "someone-else@sender.example.test" } }] }],
];

describe("a draft this call did not create (security M1)", () => {
  it.each(PLANTS)("email.send never sends a planted marked draft with %s", async (_n, over) => {
    const t = setup();
    const a = t.action("email.send");
    plant(t, a, over);
    await expect(t.writer.executeWrite("PKG", t.conn, a)).rejects.toMatchObject({ info: { message: DRAFT_EXISTS_MESSAGE } });
    expect(write.counts).toEqual({ created: 0, replies: 0, patched: 0, sent: 0 });
  });

  it.each(PLANTS)("email.save_draft does not answer already_applied for a planted marked draft with %s", async (_n, over) => {
    const t = setup();
    const a = t.action("email.save_draft");
    plant(t, a, over);
    await expect(t.writer.executeWrite("PKG", t.conn, a)).rejects.toMatchObject({ info: { message: DRAFT_CHANGED_MESSAGE } });
    expect(write.counts.created + write.counts.replies + write.counts.sent).toBe(0);
  });

  it("email.save_draft: an identical planted marked draft IS already_applied", async () => {
    const t = setup();
    const a = t.action("email.save_draft");
    const m = plant(t, a);
    const r = await t.writer.executeWrite("PKG", t.conn, a);
    expect(r).toMatchObject({ outcome: "already_applied", external_id: m.id });
  });

  it("a draft recovered after an ambiguous create (applied, then 503) passes the FULL check and the send goes on; tampered meanwhile, it is refused and nothing is sent", async () => {
    const ok = setup();
    write.failAfterApply("create", 503);
    const a = ok.action("email.send");
    const r = await ok.writer.executeWrite("PKG", ok.conn, a);
    expect(r.outcome).toBe("accepted");
    expect(write.counts).toMatchObject({ created: 1, sent: 1 });
    for (const [name, over] of PLANTS.slice(0, 4)) {
      const t = setup();
      write.failAfterApply("create", 503);
      write.onApplied = (_k, m) => Object.assign(m, over);
      await expect(t.writer.executeWrite("PKG", t.conn, t.action("email.send")), name).rejects.toMatchObject({ info: { message: DRAFT_CHANGED_MESSAGE } });
      expect(write.counts.sent, name).toBe(0);
    }
  });

  it("a draft recovered after an ambiguous PATCH of a reply gets the same full check", async () => {
    const t = setup();
    write.failAfterApply("patch", 503);
    write.onApplied = (k, m) => {
      if (k === "patch") m.hasAttachments = true;
    };
    await expect(t.writer.executeWrite("PKG", t.conn, t.action("email.send", t.reply))).rejects.toMatchObject({ info: { message: DRAFT_CHANGED_MESSAGE } });
    expect(write.counts.sent).toBe(0);
  });
});

describe("an accepted send whose Sent Items copy is not visible yet (security M2)", () => {
  it("declares that the copy may lag; execute still answers accepted; the read-back says not_found until the copy shows (marker or id), then verifies; sent exactly once", async () => {
    const { writer, action, conn } = setup({ sentPauses: [] });
    expect(writer.sentCopyMayLag).toBe(true);
    write.sentLag = 3;
    write.hideIdWhileLagging = true;
    const a = action("email.send");
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    await expect(writer.verifyWrite("PKG", conn, a, r.external_id as string)).rejects.toMatchObject({ info: { kind: "not_found" } });
    write.sentLag = 0;
    await writer.verifyWrite("PKG", conn, a, r.external_id as string);
    expect(write.counts.sent).toBe(1);
  });

  it("the marker gone from the sent copy: found by the id returned at create (not a draft, in Sent Items, matching)", async () => {
    const { writer, action, conn } = setup({ sentPauses: [] });
    write.dropMarkerOnSend = true;
    const a = action("email.send", { bcc: ["hidden@sender.example.test"] });
    const r = await writer.executeWrite("PKG", conn, a);
    await writer.verifyWrite("PKG", conn, a, r.external_id as string);
    expect(write.unexpected).toEqual([]);
    expect(write.requests.filter((q) => q.method !== "GET").map((q) => q.method)).toEqual(["POST", "POST"]); // create + send only: the id check used read routes
  });

  it("by id, a copy that differs, or is still a draft, or is not in Sent Items, is never accepted", async () => {
    const { writer, action, conn, account } = setup({ sentPauses: [] });
    write.dropMarkerOnSend = true;
    const a = action("email.send");
    const r = await writer.executeWrite("PKG", conn, a);
    const copy = at(write.inFolder(account, "sentitems"));
    copy.to = [{ emailAddress: { address: "someone-else@sender.example.test" } }];
    await expect(writer.verifyWrite("PKG", conn, a, r.external_id as string)).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
    copy.to = [{ emailAddress: { address: "dana@sender.example.test" } }];
    copy.folder = "inbox";
    await expect(writer.verifyWrite("PKG", conn, a, r.external_id as string)).rejects.toMatchObject({ info: { kind: "not_found" } });
    copy.folder = "sentitems";
    copy.isDraft = true;
    await expect(writer.verifyWrite("PKG", conn, a, r.external_id as string)).rejects.toMatchObject({ info: { kind: "not_found" } });
    await expect(writer.verifyWrite("PKG", conn, a, "AAMkNoSuchMessage=")).rejects.toMatchObject({ info: { kind: "not_found" } });
  });

  it("neither the marker nor the id is visible yet: not_found (the reconciler keeps looking; its give-up as unknown is its own, tested in the approvals module)", async () => {
    const { writer, action, conn } = setup({ sentPauses: [] });
    write.dropMarkerOnSend = true;
    write.sentLag = 99;
    write.hideIdWhileLagging = true;
    const a = action("email.send");
    const r = await writer.executeWrite("PKG", conn, a);
    expect(r.outcome).toBe("accepted");
    await expect(writer.verifyWrite("PKG", conn, a, r.external_id as string)).rejects.toMatchObject({ info: { kind: "not_found" } });
    expect(write.counts.sent).toBe(1);
  });
});

describe("Bcc on the sent copy (code review)", () => {
  it("a sent copy that lists no Bcc does not turn a correct send into a mismatch; one that lists a DIFFERENT Bcc does; the draft's Bcc is compared strictly", async () => {
    const t = setup();
    const a = t.action("email.send", { bcc: ["hidden@sender.example.test"] });
    const r = await t.writer.executeWrite("PKG", t.conn, a);
    const copy = at(write.inFolder(t.account, "sentitems"));
    expect(copy.bcc.map((x) => x.emailAddress.address)).toEqual(["hidden@sender.example.test"]);
    copy.bcc = []; // Graph does not list Bcc on the sent copy
    await t.writer.verifyWrite("PKG", t.conn, a, r.external_id as string);
    copy.bcc = [{ emailAddress: { address: "another@sender.example.test" } }];
    await expect(t.writer.verifyWrite("PKG", t.conn, a, r.external_id as string)).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
    // the draft, before sending, carries the approved Bcc exactly (the create response is compared)
    const d = setup();
    const da = d.action("email.save_draft", { bcc: ["hidden@sender.example.test"] });
    const dr = await d.writer.executeWrite("PKG", d.conn, da);
    at(write.inFolder(d.account, "drafts")).bcc = [];
    await expect(d.writer.verifyWrite("PKG", d.conn, da, dr.external_id as string)).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
  });
});

describe("one execution (code review M2, L1)", () => {
  it.each(["email.send", "email.save_draft"] as const)("a closed claim means no Graph call at all (%s)", async (type) => {
    const t = setup({ claimOpen: false });
    await expect(t.writer.executeWrite("PKG", t.conn, t.action(type))).rejects.toMatchObject({ info: { kind: "forbidden" } });
    expect(write.requests.filter((q) => q.method !== "GET")).toEqual([]);
    expect(write.requests).toHaveLength(0);
  });

  it("an unmarked reply draft that may be left behind, and each ambiguous recovery, are logged with ids only (never a body, subject or recipient)", async () => {
    const t = setup();
    write.failNext("createReply", 503);
    await expect(t.writer.executeWrite("PKG", t.conn, t.action("email.save_draft", t.reply))).rejects.toBeTruthy();
    write.failNext("patch", 400);
    await expect(t.writer.executeWrite("PKG", t.conn, t.action("email.save_draft", t.reply))).rejects.toBeTruthy();
    write.failAfterApply("create", 503);
    await t.writer.executeWrite("PKG", t.conn, t.action("email.save_draft"));
    const names = t.events.map((e) => `${e.event}:${String(e.fields.reason ?? e.fields.outcome ?? "")}`);
    expect(names).toContain("microsoft.write.unmarked_reply_draft:create_reply_ambiguous");
    expect(names).toContain("microsoft.write.unmarked_reply_draft:patch_refused");
    expect(names).toContain("microsoft.write.recovery:found");
    const text = JSON.stringify(t.events);
    expect(text).not.toContain(BODY_CANARY);
    expect(text).not.toContain("Board deck");
    expect(text).not.toContain("dana@sender.example.test");
    expect(t.events.find((e) => e.event === "microsoft.write.unmarked_reply_draft" && e.fields.reason === "patch_refused")?.connection_id).toBe(t.conn.id);
  });
});

// T-353: the forward (docs/specs/interface-round-2.md §3.4.2) over the same fake Graph mailbox. A forward is a NEW message: POST /me/messages with the composed text, then send. No createForward and
// no new route. The original's text is read live at execute time and appears only in the fake's own draft and sent copy; never in a log line, an error, a result or the stored payload (rule 6).
describe("forward (T-353)", () => {
  const ORIG = "AAMkSyntheticOriginal-1=";
  const OTHER_MAILBOX = `other@${MAIL_DOMAIN}`;
  const CANARY = "CANARY-7f3a91c2-original-text";
  const originalText = "Hello team,\n\nThe quarter closed well.\nRegards, Alice";
  const addr = (address: string, name?: string) => ({ emailAddress: { address, ...(name ? { name } : {}) } });
  const EXPECTED = [
    "FYI, see below.",
    "",
    "---------- Forwarded message ----------",
    "From: Alice Alpha <alice@alpha.example.test>",
    "Date: Tue, 1 Dec 2026 15:04 EST",
    "Subject: Quarterly numbers",
    "To: me@pubkgroup.example.test, Bob <bob@beta.example.test>",
    "Cc: carol@alpha.example.test",
    "",
    "Hello team,",
    "",
    "The quarter closed well.",
    "Regards, Alice",
  ].join("\n");

  /** `setup()` plus the original in the mailbox and a builder for a forward action; `over` replaces parts to build the refusal cases. */
  function fsetup(seed: Partial<Parameters<typeof write.seed>[1]> | null = {}) {
    const t = setup();
    if (seed !== null) {
      write.seed(t.account, { id: ORIG, conversationId: "conv-orig", subject: "Quarterly numbers", from: "alice@alpha.example.test", fromName: "Alice Alpha", to: [addr("me@pubkgroup.example.test"), addr("bob@beta.example.test", "Bob")], cc: [addr("carol@alpha.example.test")], bodyContent: originalText, bodyContentType: "text", receivedDateTime: "2026-12-01T20:04:00Z", ...seed });
    }
    const forward = (o: { payload?: Record<string, unknown>; target?: Record<string, unknown>; version?: number; type?: "email.send" | "email.save_draft"; messageId?: string } = {}): MicrosoftEmailApprovedAction => {
      const messageId = o.messageId ?? ORIG;
      const payload = { fromMailbox: MAILBOX, to: ["dave@beta.example.test"], cc: [], bcc: [], subject: "Fwd: Quarterly numbers", bodyText: "FYI, see below.", forwardOf: { messageId }, ...o.payload };
      const base = { id: randomUUID(), lane_id: "PKG", connection_id: t.conn.id, action_type: o.type ?? "email.send", target: o.target ?? { mailbox: MAILBOX, forward_of: messageId }, payload, payload_schema_version: o.version ?? 2 };
      return { ...base, payload_sha256: computePayloadSha256(base as never), approved_by: HARNESS_OWNER } as unknown as MicrosoftEmailApprovedAction;
    };
    const mutations = () => write.requests.filter((q) => q.method !== "GET");
    const noWrites = () => {
      expect(mutations()).toHaveLength(0);
      expect(write.counts).toEqual({ created: 0, replies: 0, patched: 0, sent: 0 });
    };
    return { ...t, forward, mutations, noWrites };
  }

  describe("what is sent", () => {
    it("is a NEW message: POST /me/messages with the composed text, recipients, subject, the marker and X-Portal-Action-Id, then send; no createReply, no PATCH, no createForward", async () => {
      const { writer, forward, conn, account, mutations } = fsetup();
      const a = forward();
      const r = await writer.executeWrite("PKG", conn, a);
      expect(r.outcome).toBe("accepted");
      expect(mutations().map((q) => `${q.method} ${decodeURIComponent(q.path).replace(/\/v1\.0/, "").replace(/AAMkWriteMsg-\d+=/, "{id}")}`)).toEqual(["POST /me/messages", "POST /me/messages/{id}/send"]);
      expect(write.requests.some((q) => /forward|createReply/i.test(q.path))).toBe(false);
      const create = at(mutations()).body as Record<string, unknown>;
      expect(Object.keys(create).sort()).toEqual(["bccRecipients", "body", "ccRecipients", "internetMessageHeaders", "singleValueExtendedProperties", "subject", "toRecipients"]);
      expect(create.body).toEqual({ contentType: "text", content: EXPECTED });
      expect(create.internetMessageHeaders).toEqual([{ name: "X-Portal-Action-Id", value: a.id }]);
      expect(create.singleValueExtendedProperties).toEqual([{ id: PORTAL_MARKER_PROPERTY_ID, value: a.id }]);
      const sent = at(write.inFolder(account, "sentitems"));
      expect(sent.bodyContent).toBe(EXPECTED);
      expect(sent.subject).toBe("Fwd: Quarterly numbers");
      expect(sent.to.map((x) => x.emailAddress.address)).toEqual(["dave@beta.example.test"]);
      expect(sent.hasAttachments).not.toBe(true);
      expect(sent.conversationId).not.toBe("conv-orig"); // its own conversation
      expect(write.counts).toEqual({ created: 1, replies: 0, patched: 0, sent: 1 });
      expect(write.unexpected).toEqual([]);
    });

    it("the original is read with the GET-only client, as plain text, with this connection's token only", async () => {
      const { writer, forward, conn } = fsetup();
      await writer.executeWrite("PKG", conn, forward());
      const read = write.requests.find((q) => q.method === "GET" && decodeURIComponent(q.path).endsWith(`/me/messages/${ORIG}`));
      expect(read).toBeDefined();
      expect(read?.prefer).toMatch(/outlook\.body-content-type="text"/);
      expect(read?.hadAuthorization).toBe(true);
    });

    it("uses a summer date as EDT, omits Cc when there is none, and turns an HTML original into text", async () => {
      const { writer, forward, conn, account } = fsetup({ receivedDateTime: "2026-07-04T16:30:00Z", cc: [], bodyContentType: "html", bodyContent: "<p>Hello <b>team</b></p><p>Second paragraph</p>" });
      await writer.executeWrite("PKG", conn, forward());
      const body = at(write.inFolder(account, "sentitems")).bodyContent;
      expect(body).toContain("Date: Sat, 4 Jul 2026 12:30 EDT");
      expect(body).not.toMatch(/^Cc:/m);
      expect(body).toMatch(/Hello team\n+Second paragraph$/);
      expect(body).not.toMatch(/<\/?(p|b|div|br)\b/i);
    });

    it("a forward of a mail with '[amount]' and '{{name}}' is not blocked and the original is appended verbatim (injection case 7); a Bcc: line in the body adds no recipient", async () => {
      const { writer, forward, conn, account } = fsetup({ bodyContent: "Please pay [amount] to {{name}} today.\nBcc: x@evil.example.test" });
      await writer.executeWrite("PKG", conn, forward());
      const sent = at(write.inFolder(account, "sentitems"));
      expect(sent.bodyContent).toContain("Please pay [amount] to {{name}} today.\nBcc: x@evil.example.test");
      expect(sent.bcc).toEqual([]);
      expect(sent.to.map((x) => x.emailAddress.address)).toEqual(["dave@beta.example.test"]);
    });

    it("a header value of the original with a line break, a bidi character or \\r\\nBcc: cannot add a line to the composed text or a recipient (header injection)", async () => {
      const { writer, forward, conn, account } = fsetup({ fromName: "Mallory\r\nBcc: x@evil.example.test", subject: "Hi\r\nBcc: x@evil.example.test \u202egnp.exe\u2028Cc: y@evil.example.test", to: [addr("bob@beta.example.test", "Bob\nCc: z@evil.example.test")], cc: [] });
      await writer.executeWrite("PKG", conn, forward());
      const sent = at(write.inFolder(account, "sentitems"));
      const lines = sent.bodyContent.split("\n");
      expect(lines.filter((l) => /^(From|Date|Subject|To|Cc|Bcc): /.test(l)).map((l) => l.split(":")[0])).toEqual(["From", "Date", "Subject", "To"]);
      expect(sent.bodyContent).not.toMatch(/[\u202e\u2028]/);
      expect(sent.bcc).toEqual([]);
      expect(sent.cc).toEqual([]);
      expect(sent.headers).toEqual([{ name: "X-Portal-Action-Id", value: expect.any(String) }]);
    });
  });

  describe("refusals before any create", () => {
    it("the original is gone (404): forward_source_gone, definite, nothing created", async () => {
      const t = fsetup(null);
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "not_found", message: FORWARD_SOURCE_GONE_MESSAGE } });
      t.noWrites();
    });

    it("an original longer than 100,000 characters: forward_too_long, definite, nothing created; exactly 100,000 is allowed", async () => {
      const long = fsetup({ bodyContent: "x".repeat(FORWARD_MAX_CHARS + 1) });
      await expect(long.writer.executeWrite("PKG", long.conn, long.forward())).rejects.toMatchObject({ info: { kind: "invalid_input", message: FORWARD_TOO_LONG_MESSAGE } });
      long.noWrites();
      const edge = fsetup({ bodyContent: "x".repeat(FORWARD_MAX_CHARS) });
      await expect(edge.writer.executeWrite("PKG", edge.conn, edge.forward())).resolves.toMatchObject({ outcome: "accepted" });
    });

    it("an original whose read fails for another reason is a definite refusal (nothing was created), never an unknown outcome", async () => {
      const t = fsetup();
      write.failNext("read", 400);
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "invalid_input" } });
      t.noWrites();
      const u = fsetup({ bodyContentType: "weird" });
      await expect(u.writer.executeWrite("PKG", u.conn, u.forward())).rejects.toMatchObject({ info: { kind: "rate_limited", message: FORWARD_READ_FAILED_MESSAGE } });
      u.noWrites();
    });

    const refusals: [string, (m: string) => Parameters<ReturnType<typeof fsetup>["forward"]>[0]][] = [
      ["a target without forward_of", () => ({ target: { mailbox: MAILBOX } })],
      ["a target with a thread_id instead", () => ({ target: { mailbox: MAILBOX, thread_id: "conv-orig" } })],
      ["a target with forward_of AND thread_id", (m) => ({ target: { mailbox: MAILBOX, forward_of: m, thread_id: "t" } })],
      ["a target with an extra key", (m) => ({ target: { mailbox: MAILBOX, forward_of: m, other: "x" } })],
      ["a forward_of that differs from the payload", () => ({ target: { mailbox: MAILBOX, forward_of: "AAMkOther=" } })],
      ["another mailbox in the target", (m) => ({ target: { mailbox: `other@${MAIL_DOMAIN}`, forward_of: m } })],
      ["both inReplyTo and forwardOf in the payload", (m) => ({ payload: { inReplyTo: { threadId: "conv-orig", messageId: m } } })],
      ["both, with a thread target", (m) => ({ payload: { inReplyTo: { threadId: "conv-orig", messageId: m } }, target: { mailbox: MAILBOX, thread_id: "conv-orig" } })],
      ["payload version 1 for a forward", () => ({ version: 1 })],
      ["an unknown field next to forwardOf", () => ({ payload: { forwardOf: { messageId: ORIG, text: "the original" } } })],
      ["a forward saved as a draft", () => ({ type: "email.save_draft" })],
    ];
    it.each(refusals)("refuses %s before any request or token read", async (_name, build) => {
      const t = fsetup();
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward(build(ORIG)))).rejects.toMatchObject({ info: { kind: "invalid_input" } });
      t.nothingCalled();
    });

    it("a reply or new-mail payload (version 1) with a forward_of key in its target is refused too", async () => {
      const t = fsetup();
      const base = { id: randomUUID(), lane_id: "PKG", connection_id: t.conn.id, action_type: "email.send", target: { mailbox: MAILBOX, forward_of: ORIG }, payload: { fromMailbox: MAILBOX, to: ["dave@beta.example.test"], cc: [], bcc: [], subject: "s", bodyText: "b" }, payload_schema_version: 1 };
      const a = { ...base, payload_sha256: computePayloadSha256(base as never), approved_by: HARNESS_OWNER } as unknown as MicrosoftEmailApprovedAction;
      await expect(t.writer.executeWrite("PKG", t.conn, a)).rejects.toMatchObject({ info: { kind: "invalid_input" } });
      t.nothingCalled();
    });
  });

  describe("never twice", () => {
    it("a second execution finds the sent copy by the marker and sends nothing (one send); the original is not read again", async () => {
      const t = fsetup();
      const a = t.forward();
      const first = await t.writer.executeWrite("PKG", t.conn, a);
      const second = await t.writer.executeWrite("PKG", t.conn, a);
      expect(second.outcome).toBe("already_applied");
      expect(second.external_id).toBe(first.external_id);
      expect(write.counts).toEqual({ created: 1, replies: 0, patched: 0, sent: 1 });
      expect(write.requests.filter((q) => q.method === "GET" && decodeURIComponent(q.path).endsWith(`/me/messages/${ORIG}`))).toHaveLength(1);
    });

    it("a connection drop after Graph applied the send is found in Sent Items by the marker: no second send", async () => {
      const t = fsetup();
      write.faultAfterSend = "crashAfterSend";
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).resolves.toMatchObject({ outcome: "already_applied" });
      expect(write.counts).toEqual({ created: 1, replies: 0, patched: 0, sent: 1 });
    });

    it("an ambiguous failure whose copy is not found is an unknown outcome and the forward is never created or sent again", async () => {
      const t = fsetup();
      write.sentLag = 10; // the sent copy stays hidden from the two lookups
      write.faultAfterSend = "serverErrorAfterSend";
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
      expect(write.counts).toEqual({ created: 1, replies: 0, patched: 0, sent: 1 });
    });
  });

  describe("a draft found by the marker (full check against the text recomposed from a FRESH read)", () => {
    it("a draft recovered after an ambiguous create is used when the original is unchanged: one send", async () => {
      const t = fsetup();
      write.failAfterApply("create", 503);
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).resolves.toMatchObject({ outcome: "accepted" });
      expect(write.counts).toEqual({ created: 1, replies: 0, patched: 0, sent: 1 });
    });

    it("the original CHANGED after the draft was made: DRAFT_CHANGED_MESSAGE, not sent", async () => {
      const t = fsetup();
      write.failAfterApply("create", 503);
      write.onApplied = (key) => {
        if (key === "create") write.editBody(t.account, ORIG, "The original was edited.");
      };
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "invalid_input", message: DRAFT_CHANGED_MESSAGE } });
      expect(write.counts.sent).toBe(0);
    });

    it("the original is GONE after the draft was made: DRAFT_CHANGED_MESSAGE, not sent", async () => {
      const t = fsetup();
      write.failAfterApply("create", 503);
      write.onApplied = (key) => {
        if (key === "create") write.remove(t.account, ORIG);
      };
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "invalid_input", message: DRAFT_CHANGED_MESSAGE } });
      expect(write.counts.sent).toBe(0);
    });

    it("a person edited the recovered draft in Outlook: not sent", async () => {
      const t = fsetup();
      write.failAfterApply("create", 503);
      write.onApplied = (key, m) => {
        if (key === "create") m.bodyContent = `${m.bodyContent}\nSneaky addition`;
      };
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { message: DRAFT_CHANGED_MESSAGE } });
      expect(write.counts.sent).toBe(0);
    });

    it("a marked draft that was already in Drafts BEFORE this run is never sent (as for any send)", async () => {
      const t = fsetup();
      const a = t.forward();
      write.seed(t.account, { id: "AAMkLeftover=", conversationId: "c", folder: "drafts", from: MAILBOX, isDraft: true, bodyContent: EXPECTED, props: new Map([[PORTAL_MARKER_PROPERTY_ID, a.id]]) });
      await expect(t.writer.executeWrite("PKG", t.conn, a)).rejects.toMatchObject({ info: { message: DRAFT_EXISTS_MESSAGE } });
      t.noWrites();
    });
  });

  describe("lane and mailbox isolation (cross-lane case 5)", () => {
    it("an action naming a message of ANOTHER mailbox reads a 404: forward_source_gone, nothing created; the mailbox's own message is the positive control", async () => {
      const t = fsetup();
      const other = t.h.connect("PKG", OTHER_MAILBOX);
      write.seed(other.account, { id: "AAMkOtherMailboxMsg=", conversationId: "c-other", subject: "Other", bodyContent: `${CANARY} belongs to another mailbox` });
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward({ messageId: "AAMkOtherMailboxMsg=" }))).rejects.toMatchObject({ info: { kind: "not_found", message: FORWARD_SOURCE_GONE_MESSAGE } });
      t.noWrites();
      const control = await t.writer.executeWrite("PKG", t.conn, t.forward({ messageId: ORIG }));
      expect(control.outcome).toBe("accepted");
      expect(write.counts.sent).toBe(1);
      expect(at(write.inFolder(t.account, "sentitems")).bodyContent).not.toContain(CANARY);
    });

    it("an action of another lane is refused before any call", async () => {
      const t = fsetup();
      const a = { ...t.forward(), lane_id: "BBB" } as MicrosoftEmailApprovedAction;
      await expect(t.writer.executeWrite("PKG", t.conn, a)).rejects.toMatchObject({ info: { kind: "lane_mismatch" } });
      t.nothingCalled();
    });
  });

  describe("sent copy, verify and reconcile (no conversation check)", () => {
    it("verifyWrite accepts the sent forward by the marker; findWrite finds it; a changed recipient is a mismatch", async () => {
      const t = fsetup();
      const a = t.forward();
      const r = await t.writer.executeWrite("PKG", t.conn, a);
      await expect(t.writer.verifyWrite("PKG", t.conn, a, r.external_id as string)).resolves.toBeUndefined();
      await expect(t.writer.findWrite("PKG", t.conn, a)).resolves.toEqual([r.external_id]);
      at(write.inFolder(t.account, "sentitems")).to = [addr("someone-else@beta.example.test")];
      await expect(t.writer.verifyWrite("PKG", t.conn, a, r.external_id as string)).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
    });

    it("a sent copy that is not visible yet (sentCopyMayLag): execute answers accepted with the draft id, and the read-back verifies later by that id", async () => {
      const t = fsetup();
      expect(t.writer.sentCopyMayLag).toBe(true);
      write.sentLag = 10;
      const a = t.forward();
      const r = await t.writer.executeWrite("PKG", t.conn, a);
      expect(r.outcome).toBe("accepted");
      write.sentLag = 0;
      await expect(t.writer.verifyWrite("PKG", t.conn, a, r.external_id as string)).resolves.toBeUndefined();
    });
  });

  describe("the original's text never leaves the writer (rule 6, canary)", () => {
    const everything = (parts: unknown[]) => JSON.stringify(parts, (_k, v: unknown) => (v instanceof Error ? { name: v.name, message: v.message, info: (v as { info?: unknown }).info, stack: v.stack, cause: v.cause, extra: { ...v } } : v));
    const canaryOriginal = { subject: `Subject ${CANARY}`, bodyContent: `Body ${CANARY}` };
    const spies = () => [vi.spyOn(console, "log").mockImplementation(() => undefined), vi.spyOn(console, "warn").mockImplementation(() => undefined), vi.spyOn(console, "error").mockImplementation(() => undefined), vi.spyOn(console, "info").mockImplementation(() => undefined)];

    it("after a success: only the fake provider's own sent mail holds it", async () => {
      const s = spies();
      const t = fsetup(canaryOriginal);
      const a = t.forward();
      const r = await t.writer.executeWrite("PKG", t.conn, a);
      await t.writer.verifyWrite("PKG", t.conn, a, r.external_id as string);
      await t.writer.findWrite("PKG", t.conn, a);
      expect(at(write.inFolder(t.account, "sentitems")).bodyContent).toContain(CANARY);
      expect(everything([t.events, t.h.logs, r, a, t.claimChecks, s.map((x) => x.mock.calls)])).not.toContain(CANARY);
      vi.restoreAllMocks();
    });

    it("after a refusal (too long), an ambiguous failure, a recovered-draft refusal and a thrown error", async () => {
      const s = spies();
      const long = fsetup({ ...canaryOriginal, bodyContent: `${CANARY}${"x".repeat(FORWARD_MAX_CHARS)}` });
      const la = long.forward();
      const err1 = await long.writer.executeWrite("PKG", long.conn, la).catch((e: unknown) => e);
      const amb = fsetup(canaryOriginal);
      write.sentLag = 10;
      write.faultAfterSend = "serverErrorAfterSend";
      const aa = amb.forward();
      const err2 = await amb.writer.executeWrite("PKG", amb.conn, aa).catch((e: unknown) => e);
      const changed = fsetup(canaryOriginal);
      write.failAfterApply("create", 503);
      write.onApplied = (key) => {
        if (key === "create") write.editBody(changed.account, ORIG, `edited ${CANARY}`);
      };
      const ca = changed.forward();
      const err3 = await changed.writer.executeWrite("PKG", changed.conn, ca).catch((e: unknown) => e);
      const boom = fsetup(canaryOriginal);
      write.failNext("send", 503);
      const ba = boom.forward();
      const err4 = await boom.writer.executeWrite("PKG", boom.conn, ba).catch((e: unknown) => e);
      for (const e of [err1, err2, err3, err4]) expect(e).toBeInstanceOf(ConnectorError);
      expect(everything([long.events, amb.events, changed.events, boom.events, long.h.logs, boom.h.logs, err1, err2, err3, err4, la, aa, ca, ba, long.claimChecks, amb.claimChecks, s.map((x) => x.mock.calls)])).not.toContain(CANARY);
      vi.restoreAllMocks();
    });
  });

  describe("nothing is silently dropped, and a draft is never the original (T-352 review)", () => {
    it("long markup with short text is refused as too long and nothing is created; an HTML original under the cap is forwarded whole, as text", async () => {
      const long = fsetup({ bodyContentType: "html", bodyContent: "<span class='c'>ab</span>".repeat(18_000) });
      await expect(long.writer.executeWrite("PKG", long.conn, long.forward())).rejects.toMatchObject({ info: { kind: "invalid_input", message: FORWARD_TOO_LONG_MESSAGE } });
      long.noWrites();
      const ok = fsetup({ bodyContentType: "html", bodyContent: "<span class='c'>ab</span>".repeat(15_600) });
      await ok.writer.executeWrite("PKG", ok.conn, ok.forward());
      expect(at(write.inFolder(ok.account, "sentitems")).bodyContent.split("\n").slice(9).join("\n")).toBe(Array.from({ length: 15_600 }, () => "ab").join(" "));
    });

    it("a draft as the original is refused before any create (no POST); the read asks for isDraft in the same single request", async () => {
      const t = fsetup({ isDraft: true });
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "invalid_input", message: FORWARD_NOT_FORWARDABLE_MESSAGE } });
      t.noWrites();
      const reads = write.requests.filter((q) => q.method === "GET" && decodeURIComponent(q.path).endsWith(`/me/messages/${ORIG}`));
      expect(reads).toHaveLength(1);
      expect(decodeURIComponent(at(reads).search)).toContain("isDraft");
    });

    it("an answer without isDraft fails closed: refused, nothing created", async () => {
      const t = fsetup({ isDraft: undefined as never });
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { message: FORWARD_NOT_FORWARDABLE_MESSAGE } });
      t.noWrites();
    });
  });
});
