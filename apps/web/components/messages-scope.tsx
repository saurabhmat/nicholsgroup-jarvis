"use client";
// Messages: what the browser's address says about the screen (T-296; spec docs/specs/messages.md 11, 22.6). The chat list is drawn ONCE by the Messages layout (app/[laneId]/messages/layout.tsx)
// and stays mounted while only `?conn=` / `?chat=` / `?tab=` change, so it cannot know the open chat, the open tab or whether a conversation has the screen from the server: this client scope reads them
// from the address (`useSearchParams`) and hands them down (a context) and to the CSS (data attributes the panes' classes read). Nothing here is read from Microsoft or stored; the address holds a
// chat KEY (an encoded id the page validates again) and a connection id (a name, never a permission: the page and every route re-check it).
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { laneHref } from "@nichols/ui";
import { createChatMemory, memoryKey, type ChatMemory } from "@/lib/chat-memory";
import { viewOf, type MessagesTab, type MessagesView } from "@/lib/messages-view-state";
import { accountOf } from "@/lib/messages-account";
import { OpenChatContext, type OpenChatApi, type Opening } from "./messages-open-context";

/** The visual viewport must be shorter than the window by more than this (px) to count as "the keyboard is up" (a collapsing address bar is about 50 px; a keyboard is 250 or more). */
const KEYBOARD_MIN_PX = 120;
const KEYBOARD_PANE_MIN_PX = 200;
/** A field a keyboard opens for: a text-like input, a textarea, a select or an editable region. */
function isTextEntry(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  if (t instanceof HTMLInputElement) return !["button", "submit", "reset", "checkbox", "radio", "range", "file", "image", "color"].includes(t.type);
  return t.isContentEditable;
}

const Ctx = createContext<MessagesView | null>(null);
/** The screen state, or null outside a Messages scope (a test, a failure card). */
export const useMessagesView = (): MessagesView | null => useContext(Ctx);

const NO_IDS: readonly string[] = [];
/** T-364: the account the chat list is narrowed to (null: all). Chosen in the browser at once; the address keeps it (`?account=<connection id>`) with history.replaceState, so a reload keeps it and no server round trip is made. */
export type AccountFilter = { account: string | null; choose(id: string | null): void };
const AccountCtx = createContext<AccountFilter | null>(null);
export const useAccountFilter = (): AccountFilter | null => useContext(AccountCtx);

/**
 * Wraps the connected Messages screen: sets `data-view` / `data-open` (the panes' classes read them through `group-data-[...]/messages`) and provides the state. `className` is the column the page is.
 */
export function MessagesScope({ chatConns, accountIds = NO_IDS, className, children, laneId = "" }: { chatConns: readonly string[]; /** T-364: the ids of ALL the person's accounts in this company: the only values `?account=` may name. */ accountIds?: readonly string[]; className?: string; children: ReactNode; /** Part of the page memory's key (T-362). */ laneId?: string }) {
  const params = useSearchParams();
  const raw = viewOf(params, chatConns);
  // T-364: the account filter. Read from the address once (validated against the person's own accounts: anything else is ignored), then held here; a choice is written to the address without a navigation. A later navigation (a chat
  // click, Back to chats) builds an address without it, so the effect below puts it back.
  const pathname = usePathname();
  const [account, setAccount] = useState<string | null>(() => accountOf(params.get("account"), accountIds));
  const ids = useRef(accountIds);
  useEffect(() => {
    ids.current = accountIds;
  });
  const choose = useCallback((id: string | null) => {
    const valid = accountOf(id, ids.current);
    setAccount(valid);
    const url = new URL(window.location.href);
    if (valid) url.searchParams.set("account", valid);
    else url.searchParams.delete("account");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);
  const inAddress = params.get("account");
  const addressNow = params.toString();
  const isChats = raw.tab === "chats";
  useEffect(() => {
    if (account && isChats && inAddress !== account) {
      const url = new URL(window.location.href);
      url.searchParams.set("account", account);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, [account, isChats, inAddress, addressNow, pathname]);
  const filter = useMemo<AccountFilter>(() => ({ account, choose }), [account, choose]);
  // T-362: a chat opens at once. A click on a chat row sets `opening` BEFORE the page navigates; the screen then reads as "that chat is open" (the row is marked, a phone shows the conversation) and the
  // right column draws that chat's placeholder (components/messages-opening.tsx). It ends when the server's conversation for it has arrived (`settle`), or when the address moves to anything else.
  // The address stays the source of truth: nothing here outlives a navigation to another place.
  const [opening, setOpening] = useState<Opening | null>(null);
  const addr = `${raw.chatKey ?? ""}|${raw.conn ?? ""}`;
  const [seen, setSeen] = useState(addr);
  if (seen !== addr) {
    setSeen(addr);
    if (opening && !(raw.chatKey === opening.key && (opening.conn === null || raw.conn === opening.conn || raw.conn === null))) setOpening(null);
  }
  // The memory of the chats this page visit has shown: made per mounted screen (never shared across companies or people), held in a ref (writing it re-renders nothing), gone with the page.
  const [memory] = useState<ChatMemory>(() => createChatMemory());
  const settle = useCallback((conn: string, chatKey: string) => setOpening((o) => (o && o.key === chatKey && (o.rowConn === conn || o.conn === conn) ? null : o)), []);
  const api = useMemo<OpenChatApi>(
    () => ({
      opening,
      begin: setOpening,
      settle,
      recall: (conn, chatKey) => memory.get(memoryKey(laneId, conn, chatKey)),
      remember: (conn, chatKey, value) => memory.set(memoryKey(laneId, conn, chatKey), value),
    }),
    [opening, settle, laneId, memory],
  );
  const v: MessagesView = opening ? { tab: "chats", view: "chat", open: true, chatKey: opening.key, conn: opening.conn } : raw;
  const box = useRef<HTMLDivElement>(null);
  // PHONE HEIGHT (T-297 review M2). Below `lg` the conversation pane is one screen: its bottom edge must sit exactly above the fixed tab bar, with the header and back control visible and the
  // messages scrolling inside it. The chrome above it (the navy header band, the main area's padding, the page header, the notice lines) has no fixed size, so the pane's height is measured here
  // (after layout, never while rendering): window height - the tab bar's height - the pane column's distance from the top of the page. It is handed down as the CSS variable `--pane-h`, which
  // the pane's classes read (their fallback is the old calc). From `lg` the panes are sized by the flex chain and the variable is unused.
  // THE ON-SCREEN KEYBOARD (T-288, carried from the T-296 re-check). On iOS the keyboard shrinks only the VISUAL viewport (`window.innerHeight` keeps its full value) and covers the fixed tab bar. While a text
  // input INSIDE this scope has the focus and the visual viewport is clearly shorter than the window (more than KEYBOARD_MIN_PX), the pane ends at the bottom of the visual viewport instead:
  //   h = visualViewport.height + visualViewport.offsetTop - (the column's top in the window)      (the tab bar is left out of the sum: the keyboard is over it)
  // so the Send box sits just above the keyboard. On blur (or when the keyboard goes) the sum above, with the tab bar, applies again. The visual viewport's `scroll` event is listened to as well: iOS moves
  // `offsetTop` when it scrolls the focused field into view.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    let editing = false; // a text input inside the scope has the focus
    const measure = () => {
      const col = el.querySelector<HTMLElement>('[data-testid="messages-right"]');
      const bar = document.querySelector<HTMLElement>('[data-slot="tab-bar"]');
      if (!col || window.matchMedia?.("(min-width: 1024px)")?.matches) {
        el.style.removeProperty("--pane-h");
        return;
      }
      const rect = col.getBoundingClientRect();
      const vv = window.visualViewport;
      let h: number;
      const keyboard = editing && !!vv && window.innerHeight - vv.height > KEYBOARD_MIN_PX;
      if (keyboard && vv) h = Math.floor(vv.height + vv.offsetTop - rect.top);
      else h = Math.floor(window.innerHeight - (bar?.getBoundingClientRect().height ?? 0) - (rect.top + window.scrollY));
      // With the keyboard up the 256 px minimum is dropped (it would push the Send box under the keyboard): the pane keeps 200 px so the messages do not collapse to nothing, and the pane's own CSS minimum goes too.
      el.style.setProperty("--pane-h", `${Math.max(h, keyboard ? KEYBOARD_PANE_MIN_PX : 256)}px`);
      if (keyboard) el.style.setProperty("--pane-min", "0px");
      else el.style.removeProperty("--pane-min");
    };
    const focusIn = (e: FocusEvent) => {
      editing = isTextEntry(e.target);
      measure();
    };
    const focusOut = (e: FocusEvent) => {
      // moving from one field of the pane to another keeps the keyboard up; anything else ends the editing
      editing = isTextEntry(e.relatedTarget) && el.contains(e.relatedTarget as Node);
      measure();
    };
    measure();
    el.addEventListener("focusin", focusIn);
    el.addEventListener("focusout", focusOut);
    window.addEventListener("resize", measure);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", measure);
    vv?.addEventListener("scroll", measure);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(document.body);
    return () => {
      el.removeEventListener("focusin", focusIn);
      el.removeEventListener("focusout", focusOut);
      window.removeEventListener("resize", measure);
      vv?.removeEventListener("resize", measure);
      vv?.removeEventListener("scroll", measure);
      ro?.disconnect();
    };
  }, [v.view, v.open, v.chatKey]);
  return (
    <Ctx.Provider value={v}>
      <OpenChatContext.Provider value={api}>
        <AccountCtx.Provider value={filter}>
        <div ref={box} data-testid="messages-scope" data-tab={v.tab} data-view={v.view} data-open={v.open ? "true" : "false"} className={`group/messages ${className ?? ""}`}>
          {children}
        </div>
        </AccountCtx.Provider>
      </OpenChatContext.Provider>
    </Ctx.Provider>
  );
}

/** Shows `chats` on the Chats tab and `channels` on the Channels tab: both are drawn by the server (the layout cannot read the tab), only the one for the tab in the address is mounted. */
export function ByTab({ chats, channels }: { chats: ReactNode; channels: ReactNode }) {
  const v = useMessagesView();
  return <>{v?.tab === "channels" ? channels : chats}</>;
}

/** Chats | Channels (T-291). Plain links, so a tab is a stable address; hidden on a phone while a conversation has the screen. */
export function MessagesTabs({ laneId, tab, hideOnPhone }: { laneId: string; tab: MessagesTab; hideOnPhone: boolean }) {
  const base = laneHref(laneId, "messages");
  const item = (id: MessagesTab, label: string, href: string) => (
    <Link
      key={id}
      href={href}
      scroll={false}
      aria-current={tab === id ? "page" : undefined}
      data-testid={`tab-${id}`}
      className={`inline-flex min-h-11 items-center rounded-control border px-4 text-body font-medium ${tab === id ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-muted"}`}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Teams" data-testid="messages-tabs" className={`flex gap-2 ${hideOnPhone ? "hidden lg:flex" : ""}`}>
      {item("chats", "Chats", base)}
      {item("channels", "Channels", `${base}?tab=channels`)}
    </nav>
  );
}

/** The tabs, with the active one and the phone rule taken from the address. */
export function LiveTabs({ laneId }: { laneId: string }) {
  const v = useMessagesView();
  return <MessagesTabs laneId={laneId} tab={v?.tab ?? "chats"} hideOnPhone={v?.open ?? false} />;
}
