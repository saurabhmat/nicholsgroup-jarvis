// @vitest-environment jsdom
// T-375 (D-116): the group Teams page's conversation pane. It is the company's OWN conversation side for the company of the row: the module gate and the connect state are asked for that company's code, the conversation side gets exactly
// the row's connection and chat (never anything else), a connect state that needs action is a plain line, and the Send box and its "off" lines are the company's own for the same facts (the same component, the same loader: compared below).
// Fakes only; Alpha Co, example.test.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { resolveServer } from "@/tests/resolve-server";

const m = vi.hoisted(() => ({
  gate: [] as { module: string; laneId: string }[],
  stateCalls: [] as string[],
  state: { kind: "connected" } as { kind: string },
  workspace: [] as Record<string, unknown>[],
  live: [] as string[],
  scope: [] as Record<string, unknown>[],
}));

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("./module-gate", () => ({
  ModuleGate: async ({ module, params, children }: { module: string; params: Promise<{ laneId: string }>; children: ReactNode }) => (m.gate.push({ module, laneId: (await params).laneId }), children),
}));
vi.mock("@/lib/messages-state", () => ({ messagesState: async (laneId: string) => (m.stateCalls.push(laneId), m.state) }));
vi.mock("./messages-chats", () => ({
  PhoneBack: ({ href }: { href?: string }) => (href ? <a data-testid="phone-back" href={href} /> : null),
  ChatsWorkspace: async (p: Record<string, unknown>) => (m.workspace.push({ ...p, searchParams: await (p.searchParams as Promise<unknown>) }), <div data-testid="workspace" />),
  ConversationSkeleton: () => <div data-testid="skeleton" />,
  NoChatSelected: () => <div data-testid="no-chat" />,
}));
vi.mock("./messages-live", () => ({ MessagesLiveProvider: ({ laneId, expectLists, children }: { laneId: string; expectLists?: boolean; children: ReactNode }) => (m.live.push(`${laneId}:${String(expectLists === true)}`), <div data-testid="live">{children}</div>) }));
vi.mock("./messages-scope", () => ({ MessagesScope: (p: { chatConns: string[]; accountIds: string[]; laneId?: string; className: string; children: ReactNode }) => (m.scope.push({ chatConns: p.chatConns, accountIds: p.accountIds, ...(p.laneId ? { laneId: p.laneId } : {}) }), <div data-testid="scope">{p.children}</div>) }));

import { MessagesPane, MessagesPaneEmpty, MessagesPaneFrame } from "./chat-side-pane";

const CONN = "11111111-1111-4111-8111-111111111111";
beforeEach(() => {
  m.gate.length = 0;
  m.stateCalls.length = 0;
  m.workspace.length = 0;
  m.live.length = 0;
  m.scope.length = 0;
  m.state = { kind: "connected" };
});
afterEach(cleanup);
const draw = async (over: Partial<Parameters<typeof MessagesPane>[0]> = {}) => render((await resolveServer(MessagesPane({ laneId: "AA", laneName: "Alpha Co", conn: CONN, chatKey: "k1", backHref: "/group/messages?company=AA", ...over }))) as never);

describe("the group Teams pane", () => {
  it("asks the company's own gate (messages) and connect state for the row's code, and gives the conversation side exactly the row's connection and chat", async () => {
    await draw();
    expect(m.gate).toEqual([{ module: "messages", laneId: "AA" }]);
    expect(m.stateCalls).toEqual(["AA"]);
    expect(m.workspace).toHaveLength(1);
    expect(m.workspace[0]).toMatchObject({ laneId: "AA", state: { kind: "connected" }, searchParams: { conn: CONN, chat: "k1" }, backHref: "/group/messages?company=AA" });
    expect(m.live).toEqual(["AA:true"]); // expectLists: the provider never posts "seen" for a list the group page did not report
    expect(screen.getByTestId("workspace")).toBeTruthy();
  });

  it("a connect state that needs action: the conversation side is not asked, and a plain line leads to the company", async () => {
    for (const kind of ["not_connected", "reconnect", "paused", "unavailable", "no_access", "not_enabled"]) {
      m.state = { kind };
      m.workspace.length = 0;
      await draw();
      expect(m.workspace, kind).toHaveLength(0);
      expect(screen.getByTestId("group-chat-pane-state").textContent, kind).toMatch(/needs attention/);
      expect(screen.getByTestId("phone-back").getAttribute("href"), kind).toBe("/group/messages?company=AA"); // a phone has no list column here
      cleanup();
    }
  });

  it("the quiet link into the company is built from the row's own values, and shows the company's name as text", async () => {
    await draw({ laneName: "<b>Alpha</b> Co" });
    const link = screen.getByTestId("chat-open-in-company");
    expect(link.getAttribute("href")).toBe(`/AA/messages?conn=${CONN}&chat=k1`);
    expect(link.textContent).toBe("Open in <b>Alpha</b> Co");
    expect(link.querySelector("b")).toBeNull();
    expect(screen.getByTestId("group-chat-pane-top").className).toMatch(/hidden .*lg:flex/); // wide screens only: on a phone the pane's own header has Back and Open in Teams
  });

  it("the live provider is keyed by the company only, the conversation by the chat: a chat click of the same company does not mount the provider again", async () => {
    const tree = (k: string) => {
      const gate = (MessagesPane({ laneId: "AA", laneName: "Alpha Co", conn: CONN, chatKey: k, backHref: "/group/messages" }) as { props: { children: unknown[] } }).props.children[1] as { props: { children: { key: string; props: { expectLists: boolean; children: { key: string } } } } };
      return gate.props.children;
    };
    const one = tree("k1");
    const two = tree("k2");
    expect(one.key).toBe("AA");
    expect(two.key).toBe(one.key); // same key: React keeps the provider (and its loop) across the click
    expect(one.props.expectLists).toBe(true);
    expect(one.props.children.key).toBe(`${CONN}:k1`);
    expect(two.props.children.key).toBe(`${CONN}:k2`); // the conversation is new for a new chat
  });

  it("the frame: the list left, the pane right, the scope told only the open connection (or none), and no account filter of its own", () => {
    render(<MessagesPaneFrame openConn={CONN} openLane="AA" left={<i data-testid="l" />} pane={<i data-testid="p" />} />);
    expect(m.scope[0]).toEqual({ chatConns: [CONN], accountIds: [], laneId: "AA" });
    expect(screen.getByTestId("messages-left").querySelector('[data-testid="l"]')).toBeTruthy();
    expect(screen.getByTestId("messages-right").querySelector('[data-testid="p"]')).toBeTruthy();
    expect(screen.getByTestId("messages-left").className).toMatch(/group-data-\[view=chat\]\/messages:max-lg:hidden/); // a phone with a chat open shows the pane alone
    expect(screen.getByTestId("messages-right").className).toMatch(/group-data-\[view=list\]\/messages:max-lg:hidden/); // and with none open, the list alone
    cleanup();
    render(<MessagesPaneFrame openConn={null} left={null} pane={<MessagesPaneEmpty />} />);
    expect(m.scope[1]).toEqual({ chatConns: [], accountIds: [] });
    expect(screen.getByTestId("no-chat")).toBeTruthy();
  });
});
