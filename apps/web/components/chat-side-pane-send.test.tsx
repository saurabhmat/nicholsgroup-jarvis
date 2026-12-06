// @vitest-environment jsdom
// T-375 (D-116, acceptance 2): the Send box in the group pane IS the company page's: the pane draws `ChatsWorkspace`, which is the company's own `ConversationSide`. For the same facts (ready, and each reason a gate is off) the
// two draw the same thing, and the send view is asked for the same company, connection, account and person. A chat that no usable account of the person opens, and a company that does not list chats, draw what the company page draws.
// Fakes only; Alpha Co, example.test.
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@nichols/core/auth";
import { resolveServer } from "@/tests/resolve-server";
import { encodeChatKey } from "@/lib/teams-chat-key";
import { SEND_OFF_TEXT } from "@/lib/teams-wording";
import type { MessagesState } from "@/lib/teams-messages";

const CHAT = "19:abc123def456@thread.v2";
const KEY = encodeChatKey(CHAT);
const CONN = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000c2";
const USER = "00000000-0000-4000-8000-0000000000a1";

const m = vi.hoisted(() => ({
  send: { kind: "ready", account: "pat@alpha.example.test" } as { kind: "ready"; account: string } | { kind: "off"; reason: string },
  sendCalls: [] as unknown[][],
  convCalls: [] as unknown[][],
  roleCodes: [] as string[],
  canWrite: true,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/group/messages", useSearchParams: () => new URLSearchParams("") }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/lib/guards", () => ({
  guards: async () => ({
    requireLane: async () => ({ session: { userId: USER }, client: {} }),
    requireRole: async (code: string) => {
      m.roleCodes.push(code);
      if (!m.canWrite) throw new AuthError("forbidden");
      return { session: { userId: USER }, client: {} };
    },
  }),
}));
vi.mock("@nichols/approvals/wire", () => ({ approvalsDeps: { readFacts: async () => ({}) } }));
vi.mock("@/lib/teams-send-view", () => ({ loadSendView: async (deps: { canWrite: () => Promise<boolean> }, ...a: unknown[]) => (await deps.canWrite(), m.sendCalls.push(a), m.send) }));
vi.mock("@/lib/teams-chats", async (orig) => ({
  ...(await orig<typeof import("@/lib/teams-chats")>()),
  loadConversation: async (...a: unknown[]) => (
    m.convCalls.push([(a[0] as { laneId: string; connectionId: string }).laneId, (a[0] as { connectionId: string }).connectionId, a[2]]),
    {
      kind: "ok", chatKey: KEY, conn: CONN, account: null, accountName: null, title: "Team chat", subtitle: "3 people", external: false, group: true, openUrl: `https://teams.microsoft.com/l/chat/${CHAT}/conversations`, call: "available",
      messages: [], nextBefore: null, readThrough: null,
    }
  ),
}));

import { ChatsWorkspace, ConversationSide } from "./messages-chats";

const account = (id: string, over: Record<string, unknown> = {}) => ({ connectionId: id, account: "pat@alpha.example.test", label: "alpha.example.test", usable: true, degraded: false, missing: [], has: ["chat_read", "call_links"], ...over });
const state = (over: Record<string, unknown> = {}): Extract<MessagesState, { kind: "connected" }> =>
  ({ kind: "connected", connectionId: CONN, account: "pat@alpha.example.test", degraded: false, missing: [], adminConsent: false, laneFeatures: ["chat_read", "call_links"], accounts: [account(CONN)], multi: false, canAddAnother: false, ...over }) as never;
const html = async (node: React.ReactNode) => {
  const { container } = render((await resolveServer(node)) as never);
  const out = container.innerHTML;
  cleanup();
  return out;
};
const sp = (q: Record<string, string>) => Promise.resolve(q);

beforeEach(() => {
  m.send = { kind: "ready", account: "pat@alpha.example.test" };
  m.sendCalls.length = 0;
  m.convCalls.length = 0;
  m.roleCodes.length = 0;
  m.canWrite = true;
});
afterEach(cleanup);

describe("the group pane's Send box is the company page's", () => {
  const cases: [string, typeof m.send][] = [
    ["ready", { kind: "ready", account: "pat@alpha.example.test" }],
    ...(Object.keys(SEND_OFF_TEXT) as (keyof typeof SEND_OFF_TEXT)[]).map((r): [string, typeof m.send] => [`off: ${r}`, { kind: "off", reason: r }]),
  ];
  it.each(cases)("%s: the same markup, and the send view is asked for the same company, connection, account and person", async (_n, send) => {
    m.send = send;
    const company = await html(<ConversationSide laneId="AA" state={state()} searchParams={sp({ conn: CONN, chat: KEY })} />);
    const companyCalls = m.sendCalls.splice(0);
    const pane = await html(<ChatsWorkspace laneId="AA" state={state()} searchParams={sp({ conn: CONN, chat: KEY })} />);
    expect(m.sendCalls).toEqual(companyCalls);
    expect(m.sendCalls[0]).toEqual(["AA", CONN, "pat@alpha.example.test", USER]);
    expect(pane).toBe(company);
    if (send.kind === "ready") expect(pane).toContain('data-testid="composer'); // the box
    else expect(pane).toContain(SEND_OFF_TEXT[send.reason as keyof typeof SEND_OFF_TEXT]); // the line that says which gate is off
  });

  it("the pane's only difference is the phone Back link's address", async () => {
    const company = await html(<ChatsWorkspace laneId="AA" state={state()} searchParams={sp({ conn: CONN, chat: KEY })} />);
    const pane = await html(<ChatsWorkspace laneId="AA" state={state()} searchParams={sp({ conn: CONN, chat: KEY })} backHref="/group/messages?company=AA" />);
    expect(company).toContain('href="/AA/messages"');
    expect(pane).toContain('href="/group/messages?company=AA"');
    expect(pane.replace('href="/group/messages?company=AA"', 'href="/AA/messages"')).toBe(company);
  });

  it("the conversation is read as the row's company and connection; the role check is that company's (the write role)", async () => {
    await html(<ChatsWorkspace laneId="AA" state={state()} searchParams={sp({ conn: CONN, chat: KEY })} />);
    expect(m.convCalls).toEqual([["AA", CONN, KEY]]);
    expect(m.roleCodes).toEqual(["AA"]); // `canWrite` of the company page, asked for the row's company
  });

  it("another person's, an unknown or an expired account: nothing is read and no send view is asked for, as on the company page", async () => {
    for (const s of [state({ accounts: [account(CONN), account(OTHER, { usable: false })] }), state()]) {
      m.convCalls.length = 0;
      m.sendCalls.length = 0;
      const q = { conn: s.accounts.length > 1 ? OTHER : "00000000-0000-4000-8000-0000000000ff", chat: KEY };
      const pane = await html(<ChatsWorkspace laneId="AA" state={s} searchParams={sp(q)} />);
      const company = await html(<ConversationSide laneId="AA" state={s} searchParams={sp(q)} />);
      expect(m.convCalls).toEqual([]);
      expect(m.sendCalls).toEqual([]);
      expect(pane).toBe(company);
    }
  });

  it("a company that lists no chats, or an account without chat_read: what the company page draws", async () => {
    const off = await html(<ChatsWorkspace laneId="AA" state={state({ laneFeatures: [] })} searchParams={sp({ conn: CONN, chat: KEY })} />);
    expect(off).toContain("Chats are not enabled");
    expect(m.convCalls).toEqual([]);
    const none = await html(<ChatsWorkspace laneId="AA" state={state({ accounts: [account(CONN, { has: [] })] })} searchParams={sp({ conn: CONN, chat: KEY })} />);
    expect(none).toBe("");
    expect(m.convCalls).toEqual([]);
  });
});
