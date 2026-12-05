// @vitest-environment jsdom
// T-362: a chat opens at once. The memory (cap, per page, nothing stored), the row marking itself open on the click before the page navigates, the placeholder / remembered copy over the page, and the end of it.
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), prefetch: vi.fn() }), usePathname: () => "/PKG/messages", useSearchParams: () => new URLSearchParams(nav.search) }));

import { createChatMemory, CHAT_MEMORY_CAP, initialsOf, memoryKey, type RememberedChat } from "@/lib/chat-memory";
import { encodeChatKey } from "@/lib/teams-chat-key";
import type { ChatRowView, MessageView } from "@/lib/teams-chats";
import { clockTime, dayKey, fullTime } from "@/lib/teams-format";
import { ConversationMessages } from "./messages-client";
import { ChatSettled } from "./messages-open";
import { useOpenChat } from "./messages-open-context";
import { ChatStage } from "./messages-opening";
import { MessagesScope, useMessagesView } from "./messages-scope";
import { ChatListRows } from "./messages-view";

afterEach(() => {
  cleanup();
  nav.search = "";
  vi.restoreAllMocks();
});

const CONN = "00000000-0000-4000-8000-0000000000c1";
const KEY = encodeChatKey("19:abc123def456@thread.v2");
const KEY2 = encodeChatKey("19:zzz999yyy888@thread.v2");
const row = (key: string, title: string): ChatRowView => ({ key, conn: CONN, account: null, accountName: null, at: null, ord: 0, title, preview: "hello", time: "3:00 PM", unread: false, external: false });
const iso = "2026-11-23T15:00:00.000Z";
const message: MessageView = { id: "m1", images: null, at: iso, time: clockTime(iso), fullTime: fullTime(iso), day: dayKey(iso), sender: "Pat Example", senderKey: "k-pat", mine: false, edited: false, deleted: false, system: false, nodes: [{ t: "text", v: "remembered text" }], truncated: false, attachments: [], };
const remembered = (over: Partial<RememberedChat> = {}): RememberedChat => ({ title: "Project chat", subtitle: "3 people", account: null, accountName: null, openUrl: "https://teams.microsoft.com/l/chat/x/conversations", group: true, messages: [message], ...over });

describe("chat memory (pure)", () => {
  it("keeps the newest 20 chats and drops the oldest; a chat written again is the newest", () => {
    const m = createChatMemory();
    for (let i = 0; i < CHAT_MEMORY_CAP + 3; i++) m.set(`k${i}`, remembered({ title: `c${i}` }));
    expect(m.size()).toBe(CHAT_MEMORY_CAP);
    expect(m.get("k0")).toBeUndefined();
    expect(m.get("k2")).toBeUndefined();
    expect(m.get("k3")?.title).toBe("c3");
    m.set("k3", remembered({ title: "again" })); // now the newest
    m.set("k99", remembered());
    expect(m.get("k3")?.title).toBe("again");
    expect(m.get("k4")).toBeUndefined();
  });
  it("the key names the company, the account and the chat", () => {
    expect(memoryKey("PKG", "a", "k")).not.toBe(memoryKey("NCG", "a", "k"));
    expect(memoryKey("PKG", "a", "k")).not.toBe(memoryKey("PKG", "b", "k"));
    expect(memoryKey("PKG", "a", "k")).not.toBe(memoryKey("PKG", "a", "j"));
  });
  it("initials: the first letters of the first two words", () => {
    expect(initialsOf("Ann Lee")).toBe("AL");
    expect(initialsOf("finance")).toBe("F");
    expect(initialsOf("  ")).toBe("#");
    expect(initialsOf("The Big Team")).toBe("TB");
  });
});

/** What ChatListLive does: the open chat comes from the screen's view. */
function Rows() {
  const v = useMessagesView();
  return <ChatListRows rows={[row(KEY, "Project chat"), row(KEY2, "Other chat")]} selectedKey={v?.open ? v.chatKey : null} hrefFor={(k) => `/PKG/messages?chat=${k}`} />;
}
const h: { api: ReturnType<typeof useOpenChat> } = { api: null };
function Probe() {
  const a = useOpenChat();
  useEffect(() => {
    h.api = a;
  });
  return null;
}
const screenWith = (laneId = "PKG", search = "") => {
  nav.search = search;
  const ui = () => (
    <MessagesScope laneId={laneId} chatConns={[CONN]}>
      <Probe />
      <Rows />
      <ChatStage laneId={laneId}>
        <div data-testid="page-part" />
      </ChatStage>
    </MessagesScope>
  );
  return { ui, ...render(ui()) };
};

describe("T-362 a chat opens at once", () => {
  it("a click marks the row open and shows that chat's header and a placeholder in the same step, before the address changes", () => {
    screenWith();
    expect(screen.queryByTestId("conversation-opening")).toBeNull();
    fireEvent.click(screen.getAllByTestId("chat-row")[0] as HTMLElement);
    expect(screen.getAllByTestId("chat-row")[0]?.getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByTestId("chat-row")[1]?.getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("conversation-opening").getAttribute("data-remembered")).toBe("false");
    expect(screen.getByTestId("opening-title").textContent).toBe("Project chat");
    expect(screen.getByTestId("opening-skeleton")).toBeTruthy();
    expect(screen.getByTestId("messages-scope").getAttribute("data-view")).toBe("chat"); // a phone shows the conversation
    expect(screen.getByTestId("page-part")).toBeTruthy(); // the page's own part stays mounted underneath
    expect(screen.getAllByTestId("chat-row")[0]?.getAttribute("href")).toBe(`/PKG/messages?chat=${KEY}`); // still a real link
  });

  it("a click with a modifier key (a new tab) opens nothing here; the open row is not 'opened' again", () => {
    screenWith();
    fireEvent.click(screen.getAllByTestId("chat-row")[0] as HTMLElement, { ctrlKey: true });
    fireEvent.click(screen.getAllByTestId("chat-row")[0] as HTMLElement, { metaKey: true });
    fireEvent.click(screen.getAllByTestId("chat-row")[0] as HTMLElement, { button: 1 });
    expect(screen.queryByTestId("conversation-opening")).toBeNull();
  });

  it("it ends when the address has changed to something else, and when the server's conversation has arrived", () => {
    const { rerender, ui } = screenWith();
    fireEvent.click(screen.getAllByTestId("chat-row")[0] as HTMLElement);
    expect(screen.getByTestId("conversation-opening")).toBeTruthy();
    nav.search = `chat=${KEY}`; // the address moved to the chat: the placeholder stays until the conversation arrives
    rerender(ui());
    expect(screen.getByTestId("conversation-opening")).toBeTruthy();
    nav.search = ""; // back to the list
    rerender(ui());
    expect(screen.queryByTestId("conversation-opening")).toBeNull();
    // and by the conversation arriving
    fireEvent.click(screen.getAllByTestId("chat-row")[1] as HTMLElement);
    expect(screen.getByTestId("conversation-opening")).toBeTruthy();
    rerender(
      <MessagesScope laneId="PKG" chatConns={[CONN]}>
        <Rows />
        <ChatStage laneId="PKG">
          <ChatSettled conn={CONN} chatKey={KEY} />
        </ChatStage>
      </MessagesScope>,
    );
    expect(screen.getByTestId("conversation-opening")).toBeTruthy(); // another chat's conversation does not end it
    rerender(
      <MessagesScope laneId="PKG" chatConns={[CONN]}>
        <Rows />
        <ChatStage laneId="PKG">
          <ChatSettled conn={CONN} chatKey={KEY2} />
        </ChatStage>
      </MessagesScope>,
    );
    expect(screen.queryByTestId("conversation-opening")).toBeNull();
  });

  it("a chat shown before in this visit is drawn from memory with the box not usable and 'Updating…'; the server's conversation replaces it", () => {
    screenWith();
    act(() => h.api?.remember(CONN, KEY, remembered()));
    fireEvent.click(screen.getAllByTestId("chat-row")[0] as HTMLElement);
    expect(screen.getByTestId("conversation-opening").getAttribute("data-remembered")).toBe("true");
    expect(screen.getByTestId("opening-messages").textContent).toContain("remembered text");
    expect(screen.getByTestId("opening-updating").textContent).toBe("Updating…");
    expect((screen.getByTestId("opening-composer") as HTMLTextAreaElement).disabled).toBe(true);
    act(() => h.api?.settle(CONN, KEY));
    expect(screen.queryByTestId("conversation-opening")).toBeNull();
  });

  it("another chat, another account or another company is never shown from memory; a second screen starts empty", () => {
    screenWith();
    act(() => h.api?.remember(CONN, KEY, remembered()));
    expect(h.api?.recall(CONN, KEY2)).toBeUndefined();
    expect(h.api?.recall("00000000-0000-4000-8000-0000000000c2", KEY)).toBeUndefined();
    expect(h.api?.recall(CONN, KEY)?.title).toBe("Project chat");
    cleanup();
    screenWith("PKG"); // a new mounted screen (a reload, a sign-out, another company's page)
    expect(h.api?.recall(CONN, KEY)).toBeUndefined();
    act(() => h.api?.remember(CONN, KEY, remembered()));
    cleanup();
    screenWith("NCG");
    expect(h.api?.recall(CONN, KEY)).toBeUndefined();
  });

  it("two screens at once do not share a memory", () => {
    const seen: { current: ReturnType<typeof useOpenChat> }[] = [{ current: null }, { current: null }];
    function P({ into }: { into: (a: ReturnType<typeof useOpenChat>) => void }) {
      const a = useOpenChat();
      useEffect(() => {
        into(a);
      });
      return null;
    }
    render(
      <>
        <MessagesScope laneId="PKG" chatConns={[CONN]}>
          <P into={(a) => void (seen[0] = { current: a })} />
        </MessagesScope>
        <MessagesScope laneId="PKG" chatConns={[CONN]}>
          <P into={(a) => void (seen[1] = { current: a })} />
        </MessagesScope>
      </>,
    );
    const [a, b] = [seen[0]?.current, seen[1]?.current];
    act(() => a?.remember(CONN, KEY, remembered()));
    expect(a?.recall(CONN, KEY)).toBeDefined();
    expect(b?.recall(CONN, KEY)).toBeUndefined();
  });

  it("nothing is written to browser storage or cookies, whatever is opened or remembered", () => {
    const local = vi.spyOn(Storage.prototype, "setItem");
    const cookie = vi.spyOn(document, "cookie", "set");
    screenWith();
    act(() => h.api?.remember(CONN, KEY, remembered()));
    fireEvent.click(screen.getAllByTestId("chat-row")[0] as HTMLElement);
    act(() => h.api?.settle(CONN, KEY));
    expect(local).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
  });

  it("a conversation on screen writes what it shows (messages and header facts) to the page's memory", () => {
    nav.search = `chat=${KEY}`;
    render(
      <MessagesScope laneId="PKG" chatConns={[CONN]}>
        <Probe />
        <ConversationMessages laneId="PKG" chatKey={KEY} conn={CONN} initial={[message]} nextBefore={null} group={false} facts={{ title: "Project chat", subtitle: "2 people", account: null, accountName: null, openUrl: "https://teams.microsoft.com/l/chat/x/conversations" }} />
      </MessagesScope>,
    );
    const got = h.api?.recall(CONN, KEY);
    expect(got?.title).toBe("Project chat");
    expect(got?.messages.map((m) => m.id)).toEqual(["m1"]);
  });
});
