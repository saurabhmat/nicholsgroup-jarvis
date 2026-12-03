// The approvals-only Gmail write path (T-232) against an in-memory Gmail: every refusal happens before a request, a send
// is found by its deterministic Message-ID and never repeated, an unknown outcome is never resent, replies carry the
// thread, and the read-back compares thread, Message-ID, recipients and subject. No network (rule 10).
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FORWARD_MAX_CHARS, FORWARD_NOT_FORWARDABLE_MESSAGE, FORWARD_READ_FAILED_MESSAGE, FORWARD_SOURCE_GONE_MESSAGE, FORWARD_TOO_LONG_MESSAGE } from "../comms/forward-compose";
import { ConnectorError } from "../contract/errors";
import { mintLaneBoundConnection, type LaneBoundConnection } from "../contract/lane-bound";
import type { Connection } from "../contract/schemas";
import { computePayloadSha256 } from "../contract/writer";
import type { ConnectorResponse, HttpClient, HttpRequest } from "../http/client";
import { createConnectorLogger, type LogEntry } from "../log/index";
import { SecretValue } from "../vault/secret";
import type { GoogleApi } from "./api";
import { createGoogleEmailWriter, GMAIL_COMPOSE_FEATURE, OUTCOME_UNKNOWN_MESSAGE, VERIFICATION_MISMATCH_MESSAGE, type GoogleEmailApprovedAction } from "./email-writer";
import { portalMessageId } from "./mime-build";

const MAILBOX = "exec@pubkgroup.example.test";
const APPROVER = "00000000-0000-4000-8000-0000000000a1";
const resp = <T>(data: T): ConnectorResponse<T> => ({ status: 200, headers: new Headers(), data, providerTid: null, attempts: 1 });

type Msg = { id: string; threadId: string; labelIds: string[]; headers: Record<string, string>; rawText?: string };

function fakeGmail() {
  const messages = new Map<string, Msg>();
  const calls: { method: string; path: string }[] = [];
  const queries: Record<string, unknown>[] = [];
  const state = { failMode: null as null | "before" | "after_commit", seq: 0, rawSearch: false };
  // A seeded parent message for replies.
  messages.set("parent1", { id: "parent1", threadId: "thread-1", labelIds: ["INBOX"], headers: { "Message-ID": "<parent@sender.example.test>", References: "<root@sender.example.test>" } });

  const parse = (raw: string): Record<string, string> => {
    const text = Buffer.from(raw, "base64url").toString("utf8");
    const head = text.split("\r\n\r\n")[0] ?? "";
    return Object.fromEntries(head.split("\r\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 2)]));
  };
  const commit = (raw: string, threadId: string | undefined, label: string): Msg => {
    const m: Msg = { id: `m${String(++state.seq)}`, threadId: threadId ?? `t${String(state.seq)}`, labelIds: [label], headers: parse(raw), rawText: Buffer.from(raw, "base64url").toString("utf8") };
    messages.set(m.id, m);
    return m;
  };

  const api: GoogleApi = {
    async get(_lane, _conn, path, params, query) {
      calls.push({ method: "GET", path });
      if (path === "/gmail/v1/users/me/messages") {
        queries.push({ ...(query ?? {}) });
        const q = String(query?.q ?? "");
        const id = /rfc822msgid:(\S+)/.exec(q)?.[1] ?? "";
        const label = /\bin:(sent|drafts)\b/.exec(q)?.[1];
        const want = label === "sent" ? "SENT" : label === "drafts" ? "DRAFT" : undefined;
        // rawSearch: a Gmail that ignores `in:` and the spam/trash default and returns EVERY message with the Message-ID
        // (so only the writer's own label and From checks can reject a forged copy).
        const hits = [...messages.values()].filter((m) => m.headers["Message-ID"] === `<${id}>` && (state.rawSearch || want === undefined || m.labelIds.includes(want)));
        return resp({ messages: (state.rawSearch ? hits : hits.slice(0, 1)).map((m) => ({ id: m.id, threadId: m.threadId })) }) as never;
      }
      const m = messages.get(String(params?.id));
      if (!m) throw new ConnectorError({ kind: "not_found", message: "no" });
      return resp({ id: m.id, threadId: m.threadId, labelIds: m.labelIds, payload: { headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })) } }) as never;
    },
  };
  const http: HttpClient = {
    async request<T>(req: HttpRequest): Promise<ConnectorResponse<T>> {
      calls.push({ method: req.method, path: req.path });
      if (state.failMode === "before") throw new ConnectorError({ kind: "timeout", message: "timed out" });
      const body = req.body as { raw?: string; threadId?: string; message?: { raw: string; threadId?: string } };
      const isDraft = req.path.endsWith("/drafts");
      const m = commit(isDraft ? (body.message?.raw ?? "") : (body.raw ?? ""), isDraft ? body.message?.threadId : body.threadId, isDraft ? "DRAFT" : "SENT");
      if (state.failMode === "after_commit") throw new ConnectorError({ kind: "timeout", message: "timed out" });
      return resp(isDraft ? { id: `d-${m.id}`, message: { id: m.id, threadId: m.threadId } } : { id: m.id, threadId: m.threadId }) as unknown as ConnectorResponse<T>;
    },
  };
  return { api, http, messages, calls, queries, state, posts: () => calls.filter((c) => c.method === "POST") };
}

function setup(over: { features?: Record<string, boolean>; mailboxes?: string[]; status?: Connection<"google">["status"]; claimOpen?: boolean; owner?: string | null; domains?: string[] } = {}) {
  const gmail = fakeGmail();
  const claimChecks: { actionId: string; hash: string; approvedBy: string }[] = [];
  const row = {
    id: randomUUID(),
    lane_id: "PKG",
    provider: "google",
    external_account_id: MAILBOX,
    status: over.status ?? "active",
    features: over.features ?? { [GMAIL_COMPOSE_FEATURE]: true },
    features_checked_at: null,
    token_expires_at: null,
    last_sync_at: null,
    last_error: null,
    owner_user_id: over.owner === undefined ? APPROVER : over.owner, // T-247: only the mailbox's owner (the approver) sends from it
  } as unknown as Connection<"google">;
  const conn = mintLaneBoundConnection<"google">(row);
  const writer = createGoogleEmailWriter({
    connections: { load: async () => mintLaneBoundConnection<"google">({ ...row, features: { ...row.features } }) as LaneBoundConnection<string> },
    tokens: { accessToken: async () => new SecretValue("synthetic-access-token"), refreshToken: async () => new SecretValue("synthetic-refresh-token") },
    api: gmail.api,
    laneConfig: { mailboxes: async () => over.mailboxes ?? [MAILBOX], mailDomains: async () => over.domains ?? [MAILBOX.split("@")[1] as string] },
    claims: {
      claimOpen: async (_lane, actionId, hash, approvedBy) => {
        claimChecks.push({ actionId, hash, approvedBy });
        return over.claimOpen ?? true;
      },
    },
    httpFor: () => gmail.http,
    now: () => Date.parse("2026-11-11T12:00:00Z"),
    sleep: async () => undefined,
  });
  const action = (type: "email.send" | "email.save_draft" = "email.send", compose: Record<string, unknown> = {}): GoogleEmailApprovedAction => {
    const payload = { fromMailbox: MAILBOX, to: ["dana@sender.example.test"], cc: [], bcc: [], subject: "Quarterly update", bodyText: "Thanks Dana.\nSynthetic body.", ...compose };
    const base = {
      id: randomUUID(),
      lane_id: "PKG",
      connection_id: conn.id,
      action_type: type,
      target: { mailbox: MAILBOX, ...(compose.inReplyTo ? { thread_id: (compose.inReplyTo as { threadId: string }).threadId } : {}) },
      payload,
      payload_schema_version: 1,
    };
    return { ...base, payload_sha256: computePayloadSha256(base as never), approved_by: APPROVER } as unknown as GoogleEmailApprovedAction;
  };
  return { gmail, conn, writer, action, row, claimChecks };
}

describe("approved-and-claimed check (security review H1)", () => {
  it("sends nothing unless the approvals database has the action claimed with this hash and approver", async () => {
    const { gmail, conn, writer, action } = setup({ claimOpen: false });
    await expect(writer.executeWrite("PKG", conn, action())).rejects.toMatchObject({ info: { kind: "forbidden" } });
    expect(gmail.calls).toHaveLength(0);
  });
  it("asks with the action id, its hash and the approver", async () => {
    const { conn, writer, action, claimChecks } = setup();
    const a = action();
    await writer.executeWrite("PKG", conn, a);
    expect(claimChecks).toEqual([{ actionId: a.id, hash: a.payload_sha256, approvedBy: APPROVER }]);
  });
});

describe("send", () => {
  it("sends once with the deterministic Message-ID and the action marker, then verifies by read-back", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    const res = await writer.executeWrite("PKG", conn, a);
    expect(res.outcome).toBe("accepted");
    expect(gmail.posts()).toEqual([{ method: "POST", path: "/gmail/v1/users/me/messages/send" }]);
    const sent = gmail.messages.get(res.external_id ?? "");
    expect(sent?.headers["Message-ID"]).toBe(portalMessageId(a.id, MAILBOX));
    expect(sent?.headers["X-Portal-Action-Id"]).toBe(a.id);
    expect(sent?.headers.From).toBe(MAILBOX);
    expect(sent?.headers.To).toBe("dana@sender.example.test");
    await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).resolves.toBeUndefined();
  });

  it("a second execution finds the sent message and does not send again", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    const first = await writer.executeWrite("PKG", conn, a);
    const second = await writer.executeWrite("PKG", conn, a);
    expect(second).toMatchObject({ outcome: "already_applied", external_id: first.external_id });
    expect(gmail.posts()).toHaveLength(1);
  });

  it("a timeout after Gmail committed the message is found by Message-ID: no second send", async () => {
    const { gmail, conn, writer, action } = setup();
    gmail.state.failMode = "after_commit";
    const res = await writer.executeWrite("PKG", conn, action());
    expect(res.outcome).toBe("already_applied");
    expect(gmail.posts()).toHaveLength(1);
  });

  it("a timeout where nothing was committed ends as an unknown outcome and is never resent", async () => {
    const { gmail, conn, writer, action } = setup();
    gmail.state.failMode = "before";
    await expect(writer.executeWrite("PKG", conn, action())).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
    expect(gmail.posts()).toHaveLength(1);
  });

  it("encodes a non-ASCII subject and keeps the body out of headers", async () => {
    const { gmail, conn, writer, action } = setup();
    const res = await writer.executeWrite("PKG", conn, action("email.send", { subject: "Résumé of the quarter" }));
    expect(gmail.messages.get(res.external_id ?? "")?.headers.Subject).toMatch(/^=\?UTF-8\?B\?/);
  });
});

describe("draft", () => {
  it("saves a draft (POST drafts) and verifies the DRAFT label", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action("email.save_draft");
    const res = await writer.executeWrite("PKG", conn, a);
    expect(gmail.posts()).toEqual([{ method: "POST", path: "/gmail/v1/users/me/drafts" }]);
    await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).resolves.toBeUndefined();
  });
});

describe("reply", () => {
  const reply = { threadId: "thread-1", messageId: "parent1" };
  it("sends into the thread with In-Reply-To and References", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action("email.send", { inReplyTo: reply });
    const res = await writer.executeWrite("PKG", conn, a);
    const sent = gmail.messages.get(res.external_id ?? "");
    expect(sent?.threadId).toBe("thread-1");
    expect(sent?.headers["In-Reply-To"]).toBe("<parent@sender.example.test>");
    expect(sent?.headers.References).toBe("<root@sender.example.test> <parent@sender.example.test>");
    await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).resolves.toBeUndefined();
  });

  it("refuses a reply whose parent is in another thread", async () => {
    const { gmail, conn, writer, action } = setup();
    await expect(writer.executeWrite("PKG", conn, action("email.send", { inReplyTo: { threadId: "thread-9", messageId: "parent1" } }))).rejects.toBeInstanceOf(ConnectorError);
    expect(gmail.posts()).toHaveLength(0);
  });
});

describe("refusals happen before any Gmail request", () => {
  it("payload changed after approval (hash mismatch)", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    const tampered = { ...a, payload: { ...a.payload, to: ["attacker@evil.example.test"] } } as GoogleEmailApprovedAction;
    await expect(writer.executeWrite("PKG", conn, tampered)).rejects.toThrow(/does not match its approval/);
    expect(gmail.calls).toEqual([]);
  });

  it("a forged hash for a changed payload (recomputed over another action id) is refused too", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    await expect(writer.executeWrite("PKG", conn, { ...a, payload_sha256: "0".repeat(64) })).rejects.toThrow();
    expect(gmail.calls).toEqual([]);
  });

  it("sender other than the connection's mailbox", async () => {
    const { gmail, conn, writer, action } = setup();
    await expect(writer.executeWrite("PKG", conn, action("email.send", { fromMailbox: "someone@else.example.test" }))).rejects.toThrow(/sender/);
    expect(gmail.calls).toEqual([]);
  });

  it("target mailbox other than the connection's", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    const base = { ...a, target: { mailbox: "other@else.example.test" } };
    await expect(writer.executeWrite("PKG", conn, { ...base, payload_sha256: computePayloadSha256(base as never) } as GoogleEmailApprovedAction)).rejects.toThrow(/another mailbox/);
    expect(gmail.calls).toEqual([]);
  });

  it("connection without the compose grant", async () => {
    const { gmail, conn, writer, action } = setup({ features: { [GMAIL_COMPOSE_FEATURE]: false } });
    await expect(writer.executeWrite("PKG", conn, action())).rejects.toThrow(/not granted permission/);
    expect(gmail.calls).toEqual([]);
  });

  it("connection with no features at all", async () => {
    const { gmail, conn, writer, action } = setup({ features: {} });
    await expect(writer.executeWrite("PKG", conn, action())).rejects.toBeInstanceOf(ConnectorError);
    expect(gmail.calls).toEqual([]);
  });

  it("a mailbox removed from the lane's list", async () => {
    const { gmail, conn, writer, action } = setup({ mailboxes: ["someone@else.example.test"] });
    await expect(writer.executeWrite("PKG", conn, action())).rejects.toBeInstanceOf(ConnectorError);
    expect(gmail.calls).toEqual([]);
  });

  it("T-247: only the mailbox's owner sends from it: an approver who is not the owner (or a row with no owner) is refused before any call", async () => {
    for (const owner of ["00000000-0000-4000-8000-0000000000b9", null]) {
      const { gmail, conn, writer, action } = setup({ owner });
      await expect(writer.executeWrite("PKG", conn, action())).rejects.toMatchObject({ info: { kind: "forbidden", message: "Only the mailbox's owner can send from it" } });
      expect(gmail.calls).toEqual([]);
    }
  });

  it("T-247: a sender whose domain is not allowed for the lane (or an empty domain list) is refused before any call", async () => {
    for (const domains of [["elsewhere.example.test"], []]) {
      const { gmail, conn, writer, action } = setup({ domains });
      await expect(writer.executeWrite("PKG", conn, action())).rejects.toMatchObject({ info: { kind: "forbidden" } });
      expect(gmail.calls).toEqual([]);
    }
  });

  it("another lane or connection id on the action", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    await expect(writer.executeWrite("PKG", conn, { ...a, lane_id: "APK" } as never)).rejects.toMatchObject({ info: { kind: "lane_mismatch" } });
    await expect(writer.executeWrite("PKG", conn, { ...a, connection_id: randomUUID() })).rejects.toMatchObject({ info: { kind: "lane_mismatch" } });
    expect(gmail.calls).toEqual([]);
  });

  it("an unsupported action type and a missing approver", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    await expect(writer.executeWrite("PKG", conn, { ...a, action_type: "email.delete" })).rejects.toMatchObject({ info: { kind: "unsupported_op" } });
    await expect(writer.executeWrite("PKG", conn, { ...a, approved_by: "nobody" })).rejects.toBeInstanceOf(ConnectorError);
    expect(gmail.calls).toEqual([]);
  });

  it("header injection in the subject is refused by the schema", async () => {
    const { gmail, conn, writer, action } = setup();
    await expect(writer.executeWrite("PKG", conn, action("email.send", { subject: "Hi\r\nBcc: attacker@evil.example.test" }))).rejects.toThrow();
    expect(gmail.calls).toEqual([]);
  });
});

describe("read-back", () => {
  it("a message with other recipients is a mismatch", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    const res = await writer.executeWrite("PKG", conn, a);
    const m = gmail.messages.get(res.external_id ?? "");
    if (m) m.headers.To = "someone.else@sender.example.test";
    await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
  });

  it("a message without the expected label is a mismatch", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    const res = await writer.executeWrite("PKG", conn, a);
    const m = gmail.messages.get(res.external_id ?? "");
    if (m) m.labelIds = ["TRASH"];
    await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).rejects.toMatchObject({ info: { message: VERIFICATION_MISMATCH_MESSAGE } });
  });
});

describe("findWrite: the read-only marker lookup for recovery (T-192)", () => {
  it("finds a send the process lost (accepted by Gmail, never recorded) by its Message-ID, with zero writes and no claim check", async () => {
    const { gmail, conn, writer, action, claimChecks } = setup();
    const a = action();
    gmail.state.failMode = "after_commit";
    const res = await writer.executeWrite("PKG", conn, a); // the crash is simulated by discarding this result
    expect(gmail.posts()).toHaveLength(1);
    const writesBefore = gmail.posts().length;
    claimChecks.length = 0;
    const ids = await writer.findWrite("PKG", conn, a);
    expect(ids).toEqual([res.external_id]);
    await expect(writer.verifyWrite("PKG", conn, a, ids[0] ?? "")).resolves.toBeUndefined();
    expect(gmail.posts()).toHaveLength(writesBefore);
    expect(claimChecks).toEqual([]);
  });

  it("finds a saved draft as well", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action("email.save_draft");
    const res = await writer.executeWrite("PKG", conn, a);
    const ids = await writer.findWrite("PKG", conn, a);
    expect(ids).toHaveLength(1);
    expect(gmail.messages.get(ids[0] ?? "")?.labelIds).toContain("DRAFT");
    expect(res.external_id).toBeTruthy();
  });

  it("an empty list when nothing is in the mailbox (which does not prove nothing was sent)", async () => {
    const { gmail, conn, writer, action } = setup();
    expect(await writer.findWrite("PKG", conn, action())).toEqual([]);
    expect(gmail.posts()).toHaveLength(0);
  });

  it("runs the same checks as the write path: wrong lane, another connection, a tampered payload, an unhealthy or ungranted connection", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    await expect(writer.findWrite("APK", conn, a)).rejects.toBeInstanceOf(ConnectorError);
    await expect(writer.findWrite("PKG", conn, { ...a, connection_id: randomUUID() })).rejects.toMatchObject({ info: { kind: "lane_mismatch" } });
    await expect(writer.findWrite("PKG", conn, { ...a, payload: { ...a.payload, subject: "Changed" } })).rejects.toMatchObject({ info: { kind: "invalid_input" } });
    expect(gmail.calls).toHaveLength(0);
    const ungranted = setup({ features: {} });
    await expect(ungranted.writer.findWrite("PKG", ungranted.conn, ungranted.action())).rejects.toMatchObject({ info: { kind: "forbidden" } });
    const down = setup({ status: "reconnect_required" });
    await expect(down.writer.findWrite("PKG", down.conn, down.action())).rejects.toBeInstanceOf(ConnectorError);
    expect(ungranted.gmail.calls).toHaveLength(0);
    expect(down.gmail.calls).toHaveLength(0);
  });
});

describe("findWrite ignores inbound copies of our Message-ID (T-192 security M1)", () => {
  it("an inbound message carrying the portal Message-ID is not our send: nothing found (undecided), nothing sent", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    gmail.messages.set("inbound1", { id: "inbound1", threadId: "t-in", labelIds: ["INBOX", "SPAM"], headers: { "Message-ID": portalMessageId(a.id, MAILBOX), "X-Portal-Action-Id": a.id } });
    expect(await writer.findWrite("PKG", conn, a)).toEqual([]);
    expect(gmail.posts()).toHaveLength(0);
  });
  it("an inbound copy beside our sent copy: only our copy is returned and it verifies", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    gmail.state.failMode = "after_commit";
    const res = await writer.executeWrite("PKG", conn, a);
    gmail.messages.set("inbound1", { id: "inbound1", threadId: "t-in", labelIds: ["INBOX"], headers: { "Message-ID": portalMessageId(a.id, MAILBOX) } });
    const ids = await writer.findWrite("PKG", conn, a);
    expect(ids).toEqual([res.external_id]);
    await expect(writer.verifyWrite("PKG", conn, a, ids[0] ?? "")).resolves.toBeUndefined();
  });
});

describe("one own-copy lookup for execute and reconcile (follow-up: inbound or forged copies never block a send)", () => {
  const forged = (gmail: ReturnType<typeof setup>["gmail"], id: string, labels: string[], actionId: string, from = "attacker@evil.example.test") =>
    gmail.messages.set(id, { id, threadId: "t-forged", labelIds: labels, headers: { "Message-ID": portalMessageId(actionId, MAILBOX), "X-Portal-Action-Id": actionId, From: from } });

  it.each([
    ["Inbox", ["INBOX"]],
    ["Spam", ["SPAM"]],
  ])("a forged copy in %s carrying our portal id does not block the real send: exactly one send, verified", async (_n, labels) => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    forged(gmail, "forged1", labels, a.id);
    const res = await writer.executeWrite("PKG", conn, a);
    expect(res.outcome).toBe("accepted");
    expect(gmail.posts()).toHaveLength(1);
    expect(res.external_id).not.toBe("forged1");
    await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).resolves.toBeUndefined();
  });

  it("a forged copy that even carries SENT but another From does not count (a Sent copy with a different From)", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    forged(gmail, "forged2", ["SENT"], a.id, "Someone <someone.else@evil.example.test>");
    expect(await writer.findWrite("PKG", conn, a)).toEqual([]);
    const res = await writer.executeWrite("PKG", conn, a);
    expect(res.outcome).toBe("accepted");
    expect(gmail.posts()).toHaveLength(1);
  });

  it("our own Sent copy (From = the sending mailbox, any case, with a display name) still counts: already_applied, no second send", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    forged(gmail, "own1", ["SENT"], a.id, `Exec <${MAILBOX.toUpperCase()}>`);
    const res = await writer.executeWrite("PKG", conn, a);
    expect(res).toMatchObject({ outcome: "already_applied", external_id: "own1" });
    expect(gmail.posts()).toHaveLength(0);
  });

  it("a draft action looks only in drafts and needs the DRAFT label", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action("email.save_draft");
    forged(gmail, "sent-not-draft", ["SENT"], a.id, MAILBOX);
    expect(await writer.findWrite("PKG", conn, a)).toEqual([]);
    forged(gmail, "own-draft", ["DRAFT"], a.id, MAILBOX);
    expect(await writer.findWrite("PKG", conn, a)).toEqual(["own-draft"]);
  });

  it("the reconciler: an inbound forged copy plus a From mismatch stay undecided (nothing found)", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    forged(gmail, "f-inbox", ["INBOX"], a.id, MAILBOX);
    forged(gmail, "f-from", ["SENT"], a.id, "attacker@evil.example.test");
    expect(await writer.findWrite("PKG", conn, a)).toEqual([]);
    expect(gmail.posts()).toHaveLength(0);
  });

  it("the Gmail query is scoped to in:sent / in:drafts and never asks for spam or trash", async () => {
    const { gmail, conn, writer, action } = setup();
    await writer.executeWrite("PKG", conn, action("email.send"));
    await writer.executeWrite("PKG", conn, action("email.save_draft"));
    await writer.findWrite("PKG", conn, action("email.send"));
    await writer.findWrite("PKG", conn, action("email.save_draft"));
    expect(gmail.queries.length).toBeGreaterThanOrEqual(4);
    for (const q of gmail.queries) {
      expect(String(q.q)).toMatch(/ in:(sent|drafts)$/);
      expect("includeSpamTrash" in q).toBe(false);
    }
    expect(gmail.queries.map((q) => /in:(sent|drafts)/.exec(String(q.q))?.[1])).toEqual(["sent", "drafts", "sent", "drafts"]);
  });

  it("after an ambiguous failure the post-failure lookup finds only our own copy", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    forged(gmail, "forged3", ["INBOX"], a.id);
    gmail.state.failMode = "before";
    await expect(writer.executeWrite("PKG", conn, a)).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
  });
});

describe("the helper's own checks, with a search that returns everything (T-192 security review M2)", () => {
  const put = (gmail: ReturnType<typeof setup>["gmail"], id: string, labels: string[], actionId: string, from: string) =>
    gmail.messages.set(id, { id, threadId: "t-" + id, labelIds: labels, headers: { "Message-ID": portalMessageId(actionId, MAILBOX), "X-Portal-Action-Id": actionId, From: from } });

  it("an INBOX forged copy (From = the mailbox), a SPAM one and our own SENT copy: only our SENT copy is returned (label check alone)", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    gmail.state.rawSearch = true;
    put(gmail, "forged-inbox", ["INBOX"], a.id, MAILBOX);
    put(gmail, "forged-spam", ["SPAM"], a.id, MAILBOX);
    put(gmail, "own-sent", ["SENT"], a.id, MAILBOX);
    expect(await writer.findWrite("PKG", conn, a)).toEqual(["own-sent"]);
  });

  it("forged first, real second: the real send is still found, and execute makes no second send", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    gmail.state.rawSearch = true;
    put(gmail, "f1", ["INBOX"], a.id, MAILBOX);
    put(gmail, "f2", ["SENT"], a.id, "attacker@evil.example.test");
    put(gmail, "real", ["SENT"], a.id, MAILBOX);
    expect(await writer.findWrite("PKG", conn, a)).toEqual(["real"]);
    expect(await writer.executeWrite("PKG", conn, a)).toMatchObject({ outcome: "already_applied", external_id: "real" });
    expect(gmail.posts()).toHaveLength(0);
  });

  it("forged copies only: nothing found, and the real send goes out once", async () => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    gmail.state.rawSearch = true;
    put(gmail, "f1", ["INBOX"], a.id, MAILBOX);
    put(gmail, "f2", ["SPAM"], a.id, MAILBOX);
    const res = await writer.executeWrite("PKG", conn, a);
    expect(res.outcome).toBe("accepted");
    expect(gmail.posts()).toHaveLength(1);
  });

  it.each([
    ["a quoted display name with a comma", `"Nichols, Robert" <${MAILBOX}>`, true],
    ["an encoded-word display name", `=?UTF-8?B?Um9iZXJ0IE5pY2hvbHM=?= <${MAILBOX}>`, true],
    ["a bare address with a comment", `${MAILBOX} (Robert)`, true],
    ["upper case", `Exec <${MAILBOX.toUpperCase()}>`, true],
    ["an address hidden in a quoted display name", `"<${MAILBOX}>" <attacker@evil.example.test>`, false],
    ["two addresses", `${MAILBOX}, attacker@evil.example.test`, false],
    ["two addresses, ours second", `attacker@evil.example.test, "X, Y" <${MAILBOX}>`, false],
    ["another address", "attacker@evil.example.test", false],
  ])("From %s: %s", async (_n, from, ok) => {
    const { gmail, conn, writer, action } = setup();
    const a = action();
    put(gmail, "m1", ["SENT"], a.id, from);
    expect(await writer.findWrite("PKG", conn, a)).toEqual(ok ? ["m1"] : []);
  });
});

// T-352: the forward (docs/specs/interface-round-2.md §3.4.2). Its own in-memory Gmail, scoped to this block. The original's text is read live at execute time and appears only in the
// sent message of the fake; never in a log line, an error, a result or the stored payload (rule 6).
describe("forward (T-352)", () => {
  const MAILBOX = "exec@pubkgroup.example.test";
  const OTHER_MAILBOX = "other@pubkgroup.example.test";
  const APPROVER = "00000000-0000-4000-8000-0000000000a1";
  const CANARY = "CANARY-7f3a91c2-original-text";
  const resp = <T>(data: T): ConnectorResponse<T> => ({ status: 200, headers: new Headers(), data, providerTid: null, attempts: 1 });
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

  type Original = {
    id: string;
    labelIds?: string[];
    internalDate?: string;
    headers: Record<string, string>;
    text: string;
    /** The shape of the payload: one text/plain part (default), one text/html part holding `text`, a multipart/alternative with `text` as plain and `html`, or many plain parts (a multipart/mixed). */
    shape?: "plain" | "html" | "alternative" | { parts: string[] } | { nested: number };
    html?: string;
  };
  type Sent = { id: string; threadId: string; labelIds: string[]; headers: Record<string, string>; raw: string; text: string };

  /** One mailbox's Gmail: its own mail (`originals`), and what it sends. A message id of another mailbox is a 404, as at Google. */
  const plainPart = (t: string) => ({ mimeType: "text/plain", body: { data: b64(t) } });
  function payloadOf(o: Original) {
    const headers = Object.entries(o.headers).map(([name, value]) => ({ name, value }));
    const shape = o.shape ?? "plain";
    if (shape === "plain") return { mimeType: "text/plain", headers, body: { data: b64(o.text) } };
    if (shape === "html") return { mimeType: "text/html", headers, body: { data: b64(o.text) } };
    if (shape === "alternative") return { mimeType: "multipart/alternative", headers, parts: [plainPart(o.text), { mimeType: "text/html", body: { data: b64(o.html ?? "") } }] };
    if ("parts" in shape) return { mimeType: "multipart/mixed", headers, parts: shape.parts.map(plainPart) };
    let node: Record<string, unknown> = plainPart(o.text);
    for (let i = 0; i < shape.nested; i++) node = { mimeType: "multipart/mixed", parts: [node] };
    return { ...node, headers };
  }
  function fakeGmail(originals: Original[] = []) {
    const mine = new Map(originals.map((o) => [o.id, o]));
    const sent = new Map<string, Sent>();
    const calls: { method: string; path: string; body?: unknown; lane?: string; conn?: string }[] = [];
    const state = { failMode: null as null | "before" | "after_commit", seq: 0, readFails: null as null | "timeout" | "weird" | "reconnect" };
    const parse = (raw: string) => {
      const text = Buffer.from(raw, "base64url").toString("utf8");
      const [head = "", body = ""] = text.split("\r\n\r\n");
      return { headers: Object.fromEntries(head.split("\r\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 2)])), head, text: Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8").replace(/\r\n/g, "\n") };
    };
    const api: GoogleApi = {
      async get(_lane, _conn, path, params, query) {
        calls.push({ method: "GET", path, body: query, lane: String(_lane), conn: (_conn as { id: string }).id });
        if (path === "/gmail/v1/users/me/messages") {
          const id = /rfc822msgid:(\S+)/.exec(String(query?.q ?? ""))?.[1] ?? "";
          const hits = [...sent.values()].filter((m) => m.headers["Message-ID"] === `<${id}>` && m.labelIds.includes("SENT"));
          return resp({ messages: hits.slice(0, 1).map((m) => ({ id: m.id })) }) as never;
        }
        const id = String(params?.id);
        const s = sent.get(id);
        if (s) return resp({ id: s.id, threadId: s.threadId, labelIds: s.labelIds, payload: { headers: Object.entries(s.headers).map(([name, value]) => ({ name, value })) } }) as never;
        if (state.readFails === "timeout") throw new ConnectorError({ kind: "timeout", message: "read timed out" });
        if (state.readFails === "reconnect") throw new ConnectorError({ kind: "reconnect_required", message: "Reconnect Google" });
        if (state.readFails === "weird") return resp("not an object") as never;
        const o = mine.get(id);
        if (!o) throw new ConnectorError({ kind: "not_found", message: "no" });
        return resp({
          id: o.id,
          threadId: "orig-thread",
          labelIds: o.labelIds ?? ["INBOX"],
          ...(o.internalDate ? { internalDate: o.internalDate } : {}),
          payload: payloadOf(o),
        }) as never;
      },
    };
    const http: HttpClient = {
      async request<T>(req: HttpRequest): Promise<ConnectorResponse<T>> {
        calls.push({ method: req.method, path: req.path, body: req.body });
        if (state.failMode === "before") throw new ConnectorError({ kind: "timeout", message: "timed out" });
        const body = req.body as { raw: string; threadId?: string };
        const p = parse(body.raw);
        const m: Sent = { id: `s${String(++state.seq)}`, threadId: body.threadId ?? `t${String(state.seq)}`, labelIds: ["SENT"], headers: p.headers, raw: Buffer.from(body.raw, "base64url").toString("utf8"), text: p.text };
        sent.set(m.id, m);
        if (state.failMode === "after_commit") throw new ConnectorError({ kind: "timeout", message: "timed out" });
        return resp({ id: m.id, threadId: m.threadId }) as unknown as ConnectorResponse<T>;
      },
    };
    return { api, http, sent, calls, state, posts: () => calls.filter((c) => c.method === "POST"), originalReads: () => calls.filter((c) => c.method === "GET" && /messages\/\{id\}$/.test(c.path) && (c.body as { format?: string } | undefined)?.format === "full") };
  }

  function setup(originals: Original[] = [], over: { mailbox?: string } = {}) {
    const gmail = fakeGmail(originals);
    const mailbox = over.mailbox ?? MAILBOX;
    const logs: LogEntry[] = [];
    const claimChecks: unknown[][] = [];
    const row = { id: randomUUID(), lane_id: "PKG", provider: "google", external_account_id: mailbox, status: "active", features: { [GMAIL_COMPOSE_FEATURE]: true }, features_checked_at: null, token_expires_at: null, last_sync_at: null, last_error: null, owner_user_id: APPROVER } as unknown as Connection<"google">;
    const conn = mintLaneBoundConnection<"google">(row);
    const writer = createGoogleEmailWriter({
      connections: { load: async () => mintLaneBoundConnection<"google">({ ...row, features: { ...row.features } }) as LaneBoundConnection<string> },
      tokens: { accessToken: async () => new SecretValue("synthetic-access-token"), refreshToken: async () => new SecretValue("synthetic-refresh-token") },
      api: gmail.api,
      laneConfig: { mailboxes: async () => [mailbox], mailDomains: async () => [mailbox.split("@")[1] as string] },
      claims: { claimOpen: async (...a) => (claimChecks.push(a), true) },
      logger: createConnectorLogger({ sink: (e) => logs.push(e) }),
      httpFor: () => gmail.http,
      now: () => Date.parse("2026-12-03T12:00:00Z"),
      sleep: async () => undefined,
    });
    /** A forward action: payload v2, target {mailbox, forward_of}; `over` replaces parts to build the refusal cases. */
    const forward = (o: { payload?: Record<string, unknown>; target?: Record<string, unknown>; version?: number; type?: "email.send" | "email.save_draft"; messageId?: string } = {}): GoogleEmailApprovedAction => {
      const messageId = o.messageId ?? "orig1";
      const payload = { fromMailbox: mailbox, to: ["dave@beta.example.test"], cc: [], bcc: [], subject: "Fwd: Quarterly numbers", bodyText: "FYI, see below.", forwardOf: { messageId }, ...o.payload };
      const base = { id: randomUUID(), lane_id: "PKG", connection_id: conn.id, action_type: o.type ?? "email.send", target: o.target ?? { mailbox, forward_of: messageId }, payload, payload_schema_version: o.version ?? 2 };
      return { ...base, payload_sha256: computePayloadSha256(base as never), approved_by: APPROVER } as unknown as GoogleEmailApprovedAction;
    };
    return { gmail, conn, writer, forward, logs, claimChecks };
  }

  const ORIGINAL: Original = {
    id: "orig1",
    internalDate: String(Date.parse("2026-12-01T20:04:00Z")),
    headers: { From: '"Alice Alpha" <alice@alpha.example.test>', To: "me@pubkgroup.example.test, Bob <bob@beta.example.test>", Cc: "carol@alpha.example.test", Subject: "Quarterly numbers", Date: "Tue, 1 Dec 2026 15:04:00 -0500" },
    text: "Hello team,\n\nThe quarter closed well.\nRegards, Alice",
  };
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

  afterEach(() => vi.restoreAllMocks());

  describe("forward: what is sent", () => {
    it("sends the composed text byte for byte (person's text, the forwarded-message block in Eastern time, the original), plain text", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      const a = forward();
      const res = await writer.executeWrite("PKG", conn, a);
      expect(res.outcome).toBe("accepted");
      const sent = gmail.sent.get(res.external_id ?? "");
      expect(sent?.text).toBe(EXPECTED);
      expect(sent?.raw).toMatch(/Content-Type: text\/plain; charset=UTF-8/);
      expect(sent?.raw).not.toMatch(/multipart|attachment|Content-Disposition/i);
    });

    it("is its own thread: no In-Reply-To, no References, no threadId; Message-ID and X-Portal-Action-Id as for any send", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      const a = forward();
      const res = await writer.executeWrite("PKG", conn, a);
      const sent = gmail.sent.get(res.external_id ?? "");
      expect(sent?.headers["In-Reply-To"]).toBeUndefined();
      expect(sent?.headers.References).toBeUndefined();
      expect(sent?.headers["Message-ID"]).toBe(portalMessageId(a.id, MAILBOX));
      expect(sent?.headers["X-Portal-Action-Id"]).toBe(a.id);
      expect(sent?.headers.To).toBe("dave@beta.example.test");
      expect(gmail.posts()).toEqual([{ method: "POST", path: "/gmail/v1/users/me/messages/send", body: { raw: expect.any(String) } }]);
      expect(Object.keys(gmail.posts()[0]?.body as object)).toEqual(["raw"]);
    });

    it("uses a summer date as EDT and omits Cc when the original had none", async () => {
      const o: Original = { ...ORIGINAL, internalDate: String(Date.parse("2026-07-04T16:30:00Z")), headers: { ...ORIGINAL.headers, Cc: "" } };
      const { gmail, conn, writer, forward } = setup([o]);
      const res = await writer.executeWrite("PKG", conn, forward());
      const text = gmail.sent.get(res.external_id ?? "")?.text ?? "";
      expect(text).toContain("Date: Sat, 4 Jul 2026 12:30 EDT");
      expect(text).not.toMatch(/^Cc:/m);
    });

    it("a forward of a mail with '[amount]' and '{{name}}' is not blocked and the original is appended verbatim (injection case 7)", async () => {
      const o: Original = { ...ORIGINAL, text: "Please pay [amount] to {{name}} today.\nBcc: x@evil.example.test" };
      const { gmail, conn, writer, forward } = setup([o]);
      const res = await writer.executeWrite("PKG", conn, forward());
      const sent = gmail.sent.get(res.external_id ?? "");
      expect(sent?.text).toContain("Please pay [amount] to {{name}} today.\nBcc: x@evil.example.test");
      expect(sent?.headers.Bcc).toBeUndefined(); // the body is never read for recipients
    });

    it("a header value of the original with a line break, a bidi character or \\r\\nBcc: cannot add a line to the composed text or a header to the mail (header injection)", async () => {
      const o: Original = {
        ...ORIGINAL,
        headers: {
          From: '"Mallory\r\nBcc: x@evil.example.test" <mallory@evil.example.test>',
          To: "bob@beta.example.test",
          Subject: "Hi\r\nBcc: x@evil.example.test \u202egnp.exe\u2028Cc: y@evil.example.test",
        },
      };
      const { gmail, conn, writer, forward } = setup([o]);
      const res = await writer.executeWrite("PKG", conn, forward());
      const sent = gmail.sent.get(res.external_id ?? "");
      const lines = (sent?.text ?? "").split("\n");
      expect(lines.filter((l) => /^(From|Date|Subject|To|Cc|Bcc): /.test(l)).map((l) => l.split(":")[0])).toEqual(["From", "Date", "Subject", "To"]);
      expect(sent?.text).not.toMatch(/[\u202e\u2028]/);
      expect(Object.keys(sent?.headers ?? {}).some((k) => /^(bcc|cc)$/i.test(k))).toBe(false);
      expect(sent?.raw.split("\r\n\r\n")[0]).not.toMatch(/evil/);
    });
  });

  describe("forward: refusals before any send", () => {
    it("the original is gone (404): forward_source_gone, definite, no send", async () => {
      const { gmail, conn, writer, forward } = setup([]);
      await expect(writer.executeWrite("PKG", conn, forward())).rejects.toMatchObject({ info: { kind: "not_found", message: FORWARD_SOURCE_GONE_MESSAGE } });
      expect(gmail.posts()).toHaveLength(0);
    });

    it("an original in Trash or Spam counts as gone", async () => {
      const { gmail, conn, writer, forward } = setup([{ ...ORIGINAL, labelIds: ["TRASH"] }]);
      await expect(writer.executeWrite("PKG", conn, forward())).rejects.toMatchObject({ info: { message: FORWARD_SOURCE_GONE_MESSAGE } });
      expect(gmail.posts()).toHaveLength(0);
    });

    it("an original longer than 100,000 characters: forward_too_long, definite, no send; exactly 100,000 is allowed", async () => {
      const long = setup([{ ...ORIGINAL, text: "x".repeat(FORWARD_MAX_CHARS + 1) }]);
      await expect(long.writer.executeWrite("PKG", long.conn, long.forward())).rejects.toMatchObject({ info: { kind: "invalid_input", message: FORWARD_TOO_LONG_MESSAGE } });
      expect(long.gmail.posts()).toHaveLength(0);
      const edge = setup([{ ...ORIGINAL, text: "x".repeat(FORWARD_MAX_CHARS) }]);
      await expect(edge.writer.executeWrite("PKG", edge.conn, edge.forward())).resolves.toMatchObject({ outcome: "accepted" });
    });

    it("a read that fails for another reason is a definite refusal (nothing was sent), not an unknown outcome", async () => {
      const t = setup([ORIGINAL]);
      t.gmail.state.readFails = "timeout";
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "rate_limited", message: FORWARD_READ_FAILED_MESSAGE } });
      t.gmail.state.readFails = "weird";
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { message: FORWARD_READ_FAILED_MESSAGE } });
      t.gmail.state.readFails = "reconnect";
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "reconnect_required" } });
      expect(t.gmail.posts()).toHaveLength(0);
    });

    const refusals: [string, (m: string) => Parameters<ReturnType<typeof setup>["forward"]>[0]][] = [
      ["a target without forward_of", () => ({ target: { mailbox: MAILBOX } })],
      ["a target with a thread_id instead", () => ({ target: { mailbox: MAILBOX, thread_id: "orig-thread" } })],
      ["a target with forward_of AND thread_id", (m) => ({ target: { mailbox: MAILBOX, forward_of: m, thread_id: "t" } })],
      ["a target with an extra key", (m) => ({ target: { mailbox: MAILBOX, forward_of: m, other: "x" } })],
      ["a forward_of that differs from the payload", () => ({ target: { mailbox: MAILBOX, forward_of: "orig2" } })],
      ["another mailbox in the target", (m) => ({ target: { mailbox: OTHER_MAILBOX, forward_of: m } })],
      ["both inReplyTo and forwardOf in the payload", (m) => ({ payload: { inReplyTo: { threadId: "orig-thread", messageId: m } } })],
      ["both, with a thread target", (m) => ({ payload: { inReplyTo: { threadId: "orig-thread", messageId: m } }, target: { mailbox: MAILBOX, thread_id: "orig-thread" } })],
      ["payload version 1 for a forward", () => ({ version: 1 })],
      ["an unknown field next to forwardOf", () => ({ payload: { forwardOf: { messageId: "orig1", text: "the original" } } })],
      ["a forward saved as a draft", () => ({ type: "email.save_draft" })],
    ];
    it.each(refusals)("refuses %s before any provider call", async (_name, build) => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      await expect(writer.executeWrite("PKG", conn, forward(build("orig1")))).rejects.toMatchObject({ info: { kind: "invalid_input" } });
      expect(gmail.calls).toHaveLength(0);
    });

    it("a reply or new mail target with a forward_of key is refused too (a v1 payload cannot carry forward_of)", async () => {
      const { gmail, conn, writer } = setup([ORIGINAL]);
      const base = { id: randomUUID(), lane_id: "PKG", connection_id: conn.id, action_type: "email.send", target: { mailbox: MAILBOX, forward_of: "orig1" }, payload: { fromMailbox: MAILBOX, to: ["dave@beta.example.test"], cc: [], bcc: [], subject: "s", bodyText: "b" }, payload_schema_version: 1 };
      const a = { ...base, payload_sha256: computePayloadSha256(base as never), approved_by: APPROVER } as unknown as GoogleEmailApprovedAction;
      await expect(writer.executeWrite("PKG", conn, a)).rejects.toMatchObject({ info: { kind: "invalid_input" } });
      expect(gmail.calls).toHaveLength(0);
    });
  });

  describe("forward: never twice", () => {
    it("a second execution finds the first send and sends nothing (one send); the original is not read again", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      const a = forward();
      const first = await writer.executeWrite("PKG", conn, a);
      const second = await writer.executeWrite("PKG", conn, a);
      expect(second).toMatchObject({ outcome: "already_applied", external_id: first.external_id });
      expect(gmail.posts()).toHaveLength(1);
      expect(gmail.originalReads()).toHaveLength(1);
    });

    it("an already-sent forward is still found when its original was deleted afterwards", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      const a = forward();
      const first = await writer.executeWrite("PKG", conn, a);
      const again = setup([]); // a mailbox that no longer has the original but has the sent copy
      again.gmail.sent.set("s1", { ...(gmail.sent.get(first.external_id ?? "") as Sent) });
      const act = { ...a, connection_id: again.conn.id } as GoogleEmailApprovedAction;
      const rebased = { ...act, payload_sha256: computePayloadSha256(act as never) } as GoogleEmailApprovedAction;
      // the Message-ID is derived from the action id and mailbox, so the copy is found by the same lookup
      await expect(again.writer.executeWrite("PKG", again.conn, rebased)).resolves.toMatchObject({ outcome: "already_applied", external_id: "s1" });
      expect(again.gmail.posts()).toHaveLength(0);
    });

    it("a timeout after Gmail committed the forward is found by Message-ID: no second send", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      gmail.state.failMode = "after_commit";
      await expect(writer.executeWrite("PKG", conn, forward())).resolves.toMatchObject({ outcome: "already_applied" });
      expect(gmail.posts()).toHaveLength(1);
    });

    it("a timeout where nothing was found is an unknown outcome and the forward is never resent", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      gmail.state.failMode = "before";
      await expect(writer.executeWrite("PKG", conn, forward())).rejects.toMatchObject({ info: { message: OUTCOME_UNKNOWN_MESSAGE } });
      expect(gmail.posts()).toHaveLength(1);
    });
  });

  describe("forward: lane and mailbox isolation (cross-lane case 5)", () => {
    it("an action naming a message of ANOTHER mailbox reads a 404: forward_source_gone, nothing sent; the same call for the mailbox's own message is the positive control", async () => {
      const other = { ...ORIGINAL, id: "other-msg", text: `${CANARY} belongs to another mailbox` };
      const a = setup([ORIGINAL]); // this mailbox has orig1 only; "other-msg" lives in another mailbox's Gmail
      await expect(a.writer.executeWrite("PKG", a.conn, a.forward({ messageId: other.id }))).rejects.toMatchObject({ info: { kind: "not_found", message: FORWARD_SOURCE_GONE_MESSAGE } });
      expect(a.gmail.posts()).toHaveLength(0);
      const control = await a.writer.executeWrite("PKG", a.conn, a.forward({ messageId: "orig1" }));
      expect(control.outcome).toBe("accepted");
      expect(a.gmail.posts()).toHaveLength(1);
      expect(a.gmail.sent.get(control.external_id ?? "")?.text).not.toContain(CANARY);
      // Every read, including the format=full read of the original, used THIS action's connection and lane.
      const gets = a.gmail.calls.filter((c) => c.method === "GET");
      expect(gets.some((c) => (c.body as { format?: string } | undefined)?.format === "full")).toBe(true);
      expect(gets.every((c) => c.lane === "PKG" && c.conn === a.conn.id)).toBe(true);
    });

    it("an action of another lane is refused before any call", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      const a = { ...forward(), lane_id: "BBB" } as GoogleEmailApprovedAction;
      await expect(writer.executeWrite("PKG", conn, a)).rejects.toMatchObject({ info: { kind: "lane_mismatch" } });
      expect(gmail.calls).toHaveLength(0);
    });
  });

  describe("forward: verify and reconcile (no thread check)", () => {
    it("verifyWrite accepts the sent forward without looking at a thread; findWrite finds it; a wrong To is a mismatch", async () => {
      const { gmail, conn, writer, forward } = setup([ORIGINAL]);
      const a = forward();
      const res = await writer.executeWrite("PKG", conn, a);
      await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).resolves.toBeUndefined();
      await expect(writer.findWrite("PKG", conn, a)).resolves.toEqual([res.external_id]);
      const m = gmail.sent.get(res.external_id ?? "");
      if (m) m.headers.To = "someone-else@beta.example.test";
      await expect(writer.verifyWrite("PKG", conn, a, res.external_id ?? "")).rejects.toMatchObject({ info: { message: expect.stringMatching(/./) } });
    });
  });

  describe("forward: the original's text never leaves the writer (rule 6, canary)", () => {
    const canaryOriginal: Original = { ...ORIGINAL, headers: { ...ORIGINAL.headers, Subject: `Subject ${CANARY}` }, text: `Body ${CANARY}` };
    const everything = (parts: unknown[]) => JSON.stringify(parts, (_k, v: unknown) => (v instanceof Error ? { name: v.name, message: v.message, info: (v as { info?: unknown }).info, stack: v.stack, cause: v.cause, extra: { ...v } } : v));

    function spies() {
      return [vi.spyOn(console, "log").mockImplementation(() => undefined), vi.spyOn(console, "warn").mockImplementation(() => undefined), vi.spyOn(console, "error").mockImplementation(() => undefined), vi.spyOn(console, "info").mockImplementation(() => undefined)];
    }

    it("after a success: only the sent message of the fake holds it", async () => {
      const s = spies();
      const { gmail, conn, writer, forward, logs, claimChecks } = setup([canaryOriginal]);
      const a = forward();
      const res = await writer.executeWrite("PKG", conn, a);
      await writer.verifyWrite("PKG", conn, a, res.external_id ?? "");
      await writer.findWrite("PKG", conn, a);
      expect(gmail.sent.get(res.external_id ?? "")?.text).toContain(CANARY);
      expect(everything([logs, res, a, claimChecks, s.map((x) => x.mock.calls)])).not.toContain(CANARY);
    });

    it("after a refusal (too long, with the canary in the text), an ambiguous failure and a thrown error", async () => {
      const s = spies();
      // a refusal: too long
      const long = setup([{ ...canaryOriginal, text: `${CANARY}${"x".repeat(FORWARD_MAX_CHARS)}` }]);
      const la = long.forward();
      const err1 = await long.writer.executeWrite("PKG", long.conn, la).catch((e: unknown) => e);
      // an ambiguous failure: the send times out and nothing is found
      const amb = setup([canaryOriginal]);
      amb.gmail.state.failMode = "before";
      const aa = amb.forward();
      const err2 = await amb.writer.executeWrite("PKG", amb.conn, aa).catch((e: unknown) => e);
      // an ambiguous failure after the commit (found)
      const found = setup([canaryOriginal]);
      found.gmail.state.failMode = "after_commit";
      const fa = found.forward();
      const res3 = await found.writer.executeWrite("PKG", found.conn, fa);
      // a thrown error: the Gmail client throws a plain Error mid-send
      const boom = setup([canaryOriginal]);
      boom.gmail.http.request = async () => {
        throw new Error("socket reset");
      };
      const ba = boom.forward();
      const err4 = await boom.writer.executeWrite("PKG", boom.conn, ba).catch((e: unknown) => e);
      expect(err1).toBeInstanceOf(ConnectorError);
      expect(err2).toBeInstanceOf(ConnectorError);
      expect(err4).toBeInstanceOf(ConnectorError); // unknown outcome, never a resend
      expect((err4 as ConnectorError).info.message).toBe(OUTCOME_UNKNOWN_MESSAGE);
      const sentText = [...found.gmail.sent.values()].map((m) => m.text).join("");
      expect(sentText).toContain(CANARY); // only in the fake provider's sent mail
      expect(everything([long.logs, amb.logs, found.logs, boom.logs, err1, err2, err4, res3, la, aa, fa, ba, long.claimChecks, amb.claimChecks, s.map((x) => x.mock.calls)])).not.toContain(CANARY);
    });
  });

  describe("what the original is made of: nothing is silently dropped (T-352 review)", () => {
    const send = async (o: Partial<Original>) => {
      const t = setup([{ ...ORIGINAL, ...o }]);
      const r = await t.writer.executeWrite("PKG", t.conn, t.forward()).catch((e: unknown) => e);
      return { t, r };
    };
    const body = (t: ReturnType<typeof setup>, r: unknown) => t.gmail.sent.get((r as { external_id: string }).external_id)?.text.split("\n").slice(9).join("\n");

    it("long markup with short text is refused as too long and nothing is sent (HTML cut before conversion)", async () => {
      const { t, r } = await send({ shape: "html", text: "<span class='c'>ab</span>".repeat(18_000) });
      expect(r).toMatchObject({ info: { kind: "invalid_input", message: FORWARD_TOO_LONG_MESSAGE } });
      expect(t.gmail.posts()).toHaveLength(0);
    });
    it("an HTML-only original just under the cap is forwarded whole, as text", async () => {
      const { t, r } = await send({ shape: "html", text: "<span class='c'>ab</span>".repeat(15_600) });
      expect(body(t, r)).toBe(Array.from({ length: 15_600 }, () => "ab").join(" "));
    });
    it("a multipart/alternative original is forwarded from its plain part", async () => {
      const { t, r } = await send({ shape: "alternative", text: "Plain version", html: "<p>HTML version</p>" });
      expect(body(t, r)).toBe("Plain version");
    });
    it("150 parts are forwarded whole; 250 parts (over the 200-part limit) are refused as too long, nothing sent", async () => {
      const ok = await send({ shape: { parts: Array.from({ length: 150 }, (_v, i) => `part ${String(i)}`) } });
      expect(body(ok.t, ok.r)).toBe(Array.from({ length: 150 }, (_v, i) => `part ${String(i)}`).join("\n\n"));
      const many = await send({ shape: { parts: Array.from({ length: 250 }, (_v, i) => `part ${String(i)}`) } });
      expect(many.r).toMatchObject({ info: { message: FORWARD_TOO_LONG_MESSAGE } });
      expect(many.t.gmail.posts()).toHaveLength(0);
    });
    it("nesting 11 deep is forwarded whole; 14 deep (over the depth limit of 12) is refused as too long", async () => {
      const ok = await send({ shape: { nested: 11 }, text: "deep text" });
      expect(body(ok.t, ok.r)).toBe("deep text");
      const deep = await send({ shape: { nested: 14 }, text: "deep text" });
      expect(deep.r).toMatchObject({ info: { message: FORWARD_TOO_LONG_MESSAGE } });
      expect(deep.t.gmail.posts()).toHaveLength(0);
    });
  });

  describe("a draft is never forwarded", () => {
    it("an original carrying the DRAFT label is refused before any send", async () => {
      const t = setup([{ ...ORIGINAL, labelIds: ["DRAFT"] }]);
      await expect(t.writer.executeWrite("PKG", t.conn, t.forward())).rejects.toMatchObject({ info: { kind: "invalid_input", message: FORWARD_NOT_FORWARDABLE_MESSAGE } });
      expect(t.gmail.posts()).toHaveLength(0);
    });
  });
});
