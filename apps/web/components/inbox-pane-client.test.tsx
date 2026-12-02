// @vitest-environment jsdom
// T-349: the client pieces of the Mail page's two panes: the frame (open or not from the ADDRESS), the company list's row link (selected, and the note that makes Back use router.back), the pane's top line, and the
// shared row (the group list passes no Anchor and keeps its plain link).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "/PKG/inbox", back: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useRouter: () => ({ back: nav.back }) }));

import { InboxFrame } from "./inbox-frame";
import { InboxListRow } from "./inbox-row";
import { MailPaneTop } from "./mail-pane-top";
import { SelectableRowLink } from "./selectable-row-link";
import { listPrevKey, phoneScroll } from "@/lib/inbox-links";

beforeEach(() => {
  window.sessionStorage.clear();
  nav.back.mockClear();
});
afterEach(cleanup);

const row = { messageId: "m 1/2", subject: "Alpha Co plan", fromName: "Ann", fromAddress: "ann@alpha.example.test", receivedAt: "2026-11-30T12:00:00Z", isRead: false, isImportant: false, hasAttachments: false } as never;

describe("InboxFrame", () => {
  it.each([
    ["/PKG/inbox", "false"],
    ["/PKG/inbox?filter=unread", "false"],
    ["/PKG/inbox/18c2f0a1", "true"],
    ["/PKG/inbox/a%2Fb%3Fc", "true"],
    ["/group/inbox", "false"],
  ])("%s: data-open=%s, from the address", (path, open) => {
    nav.path = path;
    render(<InboxFrame list={<p>list</p>} reader={<p>reader</p>} />);
    expect(screen.getByTestId("inbox-frame").getAttribute("data-open")).toBe(open);
    // both panes are always mounted; below lg one is hidden with CSS
    expect(screen.getByText("list")).toBeTruthy();
    expect(screen.getByText("reader")).toBeTruthy();
    expect(screen.getByTestId("inbox-list-pane").className.includes("max-lg:hidden")).toBe(open === "true");
    expect(screen.getByTestId("inbox-reader-pane").className.includes("max-lg:hidden")).toBe(open === "false");
  });
});

describe("InboxFrame on the phone: the page scroll", () => {
  const phone = (matches: boolean) => {
    window.matchMedia = ((q: string) => ({ matches, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList) as typeof window.matchMedia;
  };
  it("a mail opens at the top; closing it puts the list back where the tap was; nothing happens on desktop or while the address does not change", () => {
    const scrollTo = vi.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    phone(true);
    nav.path = "/PKG/inbox";
    phoneScroll.y = 1234;
    const { rerender } = render(<InboxFrame list={<p>list</p>} reader={<p>reader</p>} />);
    expect(scrollTo).not.toHaveBeenCalled();
    nav.path = "/PKG/inbox/m1";
    rerender(<InboxFrame list={<p>list</p>} reader={<p>reader</p>} />);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    nav.path = "/PKG/inbox";
    rerender(<InboxFrame list={<p>list</p>} reader={<p>reader</p>} />);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 1234);
    scrollTo.mockClear();
    phone(false);
    nav.path = "/PKG/inbox/m2";
    rerender(<InboxFrame list={<p>list</p>} reader={<p>reader</p>} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe("the company list's row link", () => {
  it("marks the row whose mail is open, and keeps prefetch off", () => {
    nav.path = "/PKG/inbox/m%201%2F2";
    render(<ul><InboxListRow row={row} href="/PKG/inbox/m%201%2F2?filter=unread" when="9:00 AM" Anchor={SelectableRowLink} /></ul>);
    const a = screen.getByRole("link", { name: /Alpha Co plan/ });
    expect(a.getAttribute("aria-current")).toBe("true");
    expect(a.getAttribute("href")).toBe("/PKG/inbox/m%201%2F2?filter=unread");
  });
  it("is not marked when another mail or the list is open", () => {
    nav.path = "/PKG/inbox";
    render(<ul><InboxListRow row={row} href="/PKG/inbox/m1" when="9:00 AM" Anchor={SelectableRowLink} /></ul>);
    expect(screen.getByRole("link", { name: /Alpha Co plan/ }).getAttribute("aria-current")).toBeNull();
  });
  it("a click notes that the list is the previous entry (the mail's path, per lane)", () => {
    nav.path = "/PKG/inbox";
    render(<ul><InboxListRow row={row} href="/PKG/inbox/m1?filter=unread" when="9:00 AM" Anchor={SelectableRowLink} /></ul>);
    fireEvent.click(screen.getByRole("link", { name: /Alpha Co plan/ }));
    expect(window.sessionStorage.getItem(listPrevKey("PKG"))).toBe("/PKG/inbox/m1");
  });
  it("the group list passes no Anchor: a plain link, no note", () => {
    render(<ul><InboxListRow row={row} href="/PKG/inbox/m1" when="9:00 AM" /></ul>);
    const a = screen.getByRole("link", { name: /Alpha Co plan/ });
    expect(a.getAttribute("aria-current")).toBeNull();
    fireEvent.click(a);
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("MailPaneTop", () => {
  it("'← Mail' goes back when the list is the previous entry (and clears the note)", () => {
    nav.path = "/PKG/inbox/m1";
    window.sessionStorage.setItem(listPrevKey("PKG"), "/PKG/inbox/m1");
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox?filter=unread" />);
    const notPrevented = fireEvent.click(screen.getByTestId("mail-pane-back"));
    expect(notPrevented).toBe(false); // default prevented: router.back() instead of a new entry
    expect(nav.back).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(listPrevKey("PKG"))).toBeNull();
  });
  it("is a plain link when the note is missing or names another mail (a shared link, a hard load, the group list)", () => {
    nav.path = "/PKG/inbox/m1";
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox" />);
    expect(fireEvent.click(screen.getByTestId("mail-pane-back"))).toBe(true);
    window.sessionStorage.setItem(listPrevKey("PKG"), "/PKG/inbox/other");
    expect(fireEvent.click(screen.getByTestId("mail-pane-back"))).toBe(true);
    expect(nav.back).not.toHaveBeenCalled();
  });
  it("'Close' is a link to the list with its query and never goes back", () => {
    nav.path = "/PKG/inbox/m1";
    window.sessionStorage.setItem(listPrevKey("PKG"), "/PKG/inbox/m1");
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox?mailbox=x" />);
    const close = screen.getByTestId("mail-pane-close");
    expect(close.getAttribute("href")).toBe("/PKG/inbox?mailbox=x");
    expect(close.className).toContain("max-lg:hidden");
    expect(screen.getByTestId("mail-pane-back").className).toContain("lg:hidden");
    fireEvent.click(close);
    expect(nav.back).not.toHaveBeenCalled();
  });
});
