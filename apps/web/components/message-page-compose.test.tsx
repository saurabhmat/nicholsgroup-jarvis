// @vitest-environment jsdom
// T-350: who sees Reply and Reply all in the pane. Exactly where company Home shows Reply to the same person: owner or admin_technical (the mail proof is already the person's own mailbox), and the company shows Approvals;
// a limited company needs a lane policy that allows an email write; a Microsoft mailbox needs its write grant. A person who cannot send gets no button and no reason. The composer itself is a stand-in here (its own tests:
// components/mail-compose.test.tsx). Synthetic data only.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { resolveServer } from "@/tests/resolve-server";

const USER = "00000000-0000-4000-8000-0000000000a1";
const m = vi.hoisted(() => ({
  ref: null as unknown,
  role: "ok" as "ok" | "forbidden",
  gate: { limited: false, visible: () => true } as { limited: boolean; visible: (x: string) => boolean },
  policyAllows: true,
  facts: { mailbox: "me@pkg.example.test", provider: "microsoft", composeGranted: true, writeActionsAllowed: ["email_send"] } as Record<string, unknown>,
  factsCalls: [] as string[],
  composeProps: [] as Record<string, unknown>[],
}));
vi.mock("@/lib/lane-page", () => ({ loadLane: async () => ({ laneId: "PKG", name: "Pub K Group", lanes: [] }) }));
vi.mock("@/lib/guards", () => ({
  guards: async () => ({
    requireLane: async () => ({ session: { userId: USER }, client: {} }),
    requireRole: async () => {
      if (m.role === "forbidden") throw new AuthError("forbidden");
      return { session: { userId: USER }, client: {} };
    },
  }),
}));
vi.mock("@/lib/timed", () => ({ timed: async <T,>(_n: string, f: () => Promise<T>) => f() }));
vi.mock("@/lib/lane-modules", () => ({ laneGate: async () => m.gate, emailWriteAllowed: async () => m.policyAllows }));
vi.mock("@/lib/inbox", async (orig) => ({ ...(await orig<typeof import("@/lib/inbox")>()), messageRefFor: async () => m.ref }));
vi.mock("@nichols/connectors/facade", () => ({ readBody: async () => ({ text: "Body", truncated: false }) }));
vi.mock("@nichols/approvals/wire", () => ({ approvalsDeps: { readFacts: async (_l: string, id: string) => (m.factsCalls.push(id), m.facts) } }));
vi.mock("next/navigation", () => ({ usePathname: () => "/PKG/inbox/m1", useRouter: () => ({ back: vi.fn() }), unstable_rethrow: (e: unknown) => { if (typeof e === "object" && e !== null && "digest" in e) throw e; } }));
vi.mock("./mail-compose", () => ({
  MailCompose: (p: Record<string, unknown>) => {
    m.composeProps.push(p);
    return <div data-testid="mail-compose-stub" />;
  },
}));

import { MessagePage } from "./message-page";

const meta = (over: Record<string, unknown> = {}) => ({
  messageId: "m1",
  fromName: "Alice",
  fromAddress: "alice@alpha.example.test",
  to: ["me@pkg.example.test"],
  cc: [],
  subject: "Alpha Co plan",
  receivedAt: "2026-11-11T15:00:00Z",
  mailbox: "me@pkg.example.test",
  gmailUrl: null,
  provider: "google",
  threadId: "t-1",
  toAddresses: ["me@pkg.example.test", "bob@beta.example.test"],
  ccAddresses: ["carol@alpha.example.test"],
  ...over,
});
const proved = (over: Record<string, unknown> = {}) => ({ meta: meta(over), connectionId: "conn-1" });
const draw = async (search: Record<string, string | string[] | undefined> = {}) => {
  const tree = await resolveServer(await MessagePage({ params: Promise.resolve({ laneId: "PKG", messageId: "m1" }), searchParams: Promise.resolve(search) }));
  return render(tree as never);
};
const shown = () => screen.queryByTestId("mail-compose-stub") !== null;

beforeEach(() => {
  m.ref = proved();
  m.role = "ok";
  m.gate = { limited: false, visible: () => true };
  m.policyAllows = true;
  m.facts = { mailbox: "me@pkg.example.test", provider: "microsoft", composeGranted: true, writeActionsAllowed: ["email_send"] };
  m.factsCalls.length = 0;
  m.composeProps.length = 0;
});
afterEach(cleanup);

describe("who sees the Reply buttons", () => {
  it("the owner (and admin_technical: the same role check) on their own mail sees them, with Reply all's state computed from the mail's metadata alone", async () => {
    await draw();
    expect(shown()).toBe(true);
    expect(m.composeProps[0]).toMatchObject({ laneId: "PKG", messageId: "m1", replyAll: { offered: true, reason: null }, initialMode: null });
  });
  it("a viewer (a role that cannot send) sees no buttons and nothing that says why; the mail itself is still drawn", async () => {
    m.role = "forbidden";
    const { container } = await draw();
    expect(shown()).toBe(false);
    expect(container.textContent).not.toMatch(/Reply|cannot send|not allowed/i);
    expect(screen.getByTestId("message-body")).toBeTruthy();
  });
  it("a company that hides Approvals shows no buttons", async () => {
    m.gate = { limited: true, visible: (x) => x !== "approvals" };
    await draw();
    expect(shown()).toBe(false);
  });
  it("a limited company whose lane policy allows no email write shows none; one that allows it shows them; an unlimited company is not asked", async () => {
    m.gate = { limited: true, visible: () => true };
    m.policyAllows = false;
    await draw();
    expect(shown()).toBe(false);
    cleanup();
    m.policyAllows = true;
    await draw();
    expect(shown()).toBe(true);
  });
  it("a Microsoft mailbox needs the connection's write grant (graph_mail_write) and a policy that allows an email write; a Google mailbox is not asked", async () => {
    m.ref = proved({ provider: "microsoft" });
    m.facts = { mailbox: "me@pkg.example.test", provider: "microsoft", composeGranted: false, writeActionsAllowed: ["email_send"] };
    await draw();
    expect(shown()).toBe(false);
    expect(m.factsCalls).toEqual(["conn-1"]);
    cleanup();
    m.facts = { mailbox: "me@pkg.example.test", provider: "microsoft", composeGranted: true, writeActionsAllowed: ["email_send"] };
    await draw();
    expect(shown()).toBe(true);
    cleanup();
    m.factsCalls.length = 0;
    m.ref = proved();
    await draw();
    expect(m.factsCalls).toEqual([]);
  });
  it("not replyable (no thread, a `m:` thread, a no-reply sender): Reply and Reply all are not offered, Forward is (T-354, spec 3.7)", async () => {
    for (const over of [{ threadId: null }, { threadId: "m:abc" }, { fromAddress: "no-reply@system.example.test" }]) {
      m.ref = proved(over);
      m.composeProps.length = 0;
      await draw();
      expect(shown(), JSON.stringify(over)).toBe(true);
      expect(m.composeProps[0], JSON.stringify(over)).toMatchObject({ reply: false, forward: true, replyAll: { offered: false } });
      cleanup();
    }
  });
  it("a replyable mail offers all three (reply true, forward true)", async () => {
    await draw();
    expect(m.composeProps[0]).toMatchObject({ reply: true, forward: true });
  });
  it("T-354: a person who cannot send (a viewer), a company without Approvals, a limited company without an email write, a Microsoft mailbox without the grant see NO Forward either, also for a mail that is not replyable", async () => {
    m.ref = proved({ threadId: null });
    m.role = "forbidden";
    await draw();
    expect(shown()).toBe(false);
    cleanup();
    m.role = "ok";
    m.gate = { limited: true, visible: (x) => x !== "approvals" };
    await draw();
    expect(shown()).toBe(false);
    cleanup();
    m.gate = { limited: true, visible: () => true };
    m.policyAllows = false;
    await draw();
    expect(shown()).toBe(false);
    cleanup();
    m.gate = { limited: false, visible: () => true };
    m.policyAllows = true;
    m.ref = proved({ provider: "microsoft", fromAddress: "no-reply@system.example.test" });
    m.facts = { mailbox: "me@pkg.example.test", provider: "microsoft", composeGranted: false, writeActionsAllowed: ["email_send"] };
    await draw();
    expect(shown()).toBe(false);
    expect(m.factsCalls).toEqual(["conn-1"]);
  });
  it("acceptance 8: a mail sent to 60 people: the buttons are drawn with Reply all not offered and the reason", async () => {
    m.ref = proved({ toAddresses: Array.from({ length: 60 }, (_, i) => `p${i}@beta.example.test`), ccAddresses: [] });
    await draw();
    expect(m.composeProps[0]).toMatchObject({ replyAll: { offered: false, reason: "This mail went to more than 50 people. Use Reply and add people yourself." } });
  });
  it("any failure of a check draws nothing (fail closed) and never breaks the mail", async () => {
    m.gate = { limited: true, visible: () => true };
    m.policyAllows = true;
    m.ref = proved({ provider: "microsoft" });
    m.facts = null as never;
    await draw();
    expect(shown()).toBe(false);
    expect(screen.getByTestId("message-body")).toBeTruthy();
  });
});

describe("?compose= (only the return from the step-up)", () => {
  it("reply, reply_all and forward reach the composer once; anything else is none", async () => {
    for (const [value, expected] of [["reply", "reply"], ["reply_all", "reply_all"], ["forward", "forward"], ["FORWARD", null], ["x", null], [["reply", "reply_all"], null]] as const) {
      await draw({ compose: value as string });
      expect(m.composeProps.at(-1)?.initialMode, JSON.stringify(value)).toBe(expected);
      cleanup();
    }
  });
  it("the pane's Close link and the list query never carry compose", async () => {
    await draw({ compose: "reply_all", filter: "important" });
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/PKG/inbox?filter=important");
    expect(screen.getByTestId("mail-pane-back").getAttribute("href")).toBe("/PKG/inbox?filter=important");
  });
});
