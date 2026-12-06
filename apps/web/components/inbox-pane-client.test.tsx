// @vitest-environment jsdom
// T-349: the client pieces of the Mail page's two panes: the frame (open or not from the ADDRESS, and the phone's page scroll), the company list's row link (selected, and the note that lets Back use router.back),
// the pane's top line (the note's lifetime), and the shared row (the group list passes no Anchor and keeps its plain link).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "/PKG/inbox", back: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useRouter: () => ({ back: nav.back }) }));

import { InboxFrame } from "./inbox-frame";
import { InboxListRow } from "./inbox-row";
import { MailPaneTop } from "./mail-pane-top";
import { SelectableRowLink } from "./selectable-row-link";
import { clearListPrevNotes, listPrevIs, noteListPrev, phoneScroll } from "@/lib/inbox-links";

beforeEach(() => {
  clearListPrevNotes();
  nav.back.mockClear();
});
afterEach(cleanup);

const row = { messageId: "m 1/2", subject: "Alpha Co plan", fromName: "Ann", fromAddress: "ann@alpha.example.test", receivedAt: "2026-11-30T12:00:00Z", isRead: false, isImportant: false, hasAttachments: false } as never;
const listRow = (href: string) => (
  <ul>
    <InboxListRow row={row} href={href} when="9:00 AM" Anchor={SelectableRowLink} />
  </ul>
);
const tap = () => fireEvent.click(screen.getByRole("link", { name: /Alpha Co plan/ }));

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
    // both panes contain their absolutely positioned content (hidden labels in rows), so the window never grows to the list's length
    for (const pane of ["inbox-list-pane", "inbox-reader-pane"]) expect(screen.getByTestId(pane).className.split(" ")).toContain("relative");
  });
});

describe("InboxFrame from a group address (T-373)", () => {
  it.each([
    ["/group/inbox", "false"],
    ["/group/inbox?filter=unread", "false"],
    ["/group/inbox/AA/18c2f0a1", "true"],
    ["/group/inbox/AA/a%2Fb%3Fc?filter=unread&company=AA", "true"],
    ["/group/messages", "false"],
  ])("%s: data-open=%s, from the address; below lg the other pane is hidden", (path, open) => {
    nav.path = path;
    render(<InboxFrame list={<p>list</p>} reader={<p>reader</p>} />);
    expect(screen.getByTestId("inbox-frame").getAttribute("data-open")).toBe(open);
    expect(screen.getByTestId("inbox-list-pane").className.includes("max-lg:hidden")).toBe(open === "true");
    expect(screen.getByTestId("inbox-reader-pane").className.includes("max-lg:hidden")).toBe(open === "false");
  });

  it("a row of the group list opens its own address with the list's query, marks the open row, and arms the phone's scroll for the group", () => {
    nav.path = "/group/inbox";
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    const { rerender } = render(listRow("/group/inbox/AA/m%201%2F2?filter=unread"));
    const a = screen.getByRole("link", { name: /Alpha Co plan/ });
    expect(a.getAttribute("href")).toBe("/group/inbox/AA/m%201%2F2?filter=unread");
    expect(a.getAttribute("aria-current")).toBeNull();
    tap();
    expect(phoneScroll.armed).toBe(true);
    expect(phoneScroll.lane).toBe("group");
    nav.path = "/group/inbox/AA/m%201%2F2";
    rerender(listRow("/group/inbox/AA/m%201%2F2?filter=unread"));
    expect(screen.getByRole("link", { name: /Alpha Co plan/ }).getAttribute("aria-current")).toBe("true");
  });
});

describe("InboxFrame on the phone: the page scroll", () => {
  const phone = (matches: boolean) => {
    window.matchMedia = ((q: string) => ({ matches, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList) as typeof window.matchMedia;
  };
  const frame = () => <InboxFrame list={<p>list</p>} reader={<p>reader</p>} />;
  const scrollTo = vi.fn();
  beforeEach(() => {
    scrollTo.mockClear();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    phoneScroll.armed = false;
  });

  it("a mail opens at the top; closing it puts the list back where the TAP was (once); nothing on desktop", () => {
    phone(true);
    nav.path = "/PKG/inbox";
    const { rerender } = render(frame());
    expect(scrollTo).not.toHaveBeenCalled();
    Object.assign(phoneScroll, { armed: true, lane: "PKG", y: 1234 }); // what the row tap does
    nav.path = "/PKG/inbox/m1";
    rerender(frame());
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    nav.path = "/PKG/inbox";
    rerender(frame());
    expect(scrollTo).toHaveBeenLastCalledWith(0, 1234);
    expect(phoneScroll.armed).toBe(false); // used once
    scrollTo.mockClear();
    nav.path = "/PKG/inbox/m2";
    rerender(frame());
    nav.path = "/PKG/inbox";
    rerender(frame());
    expect(scrollTo).toHaveBeenCalledTimes(1); // the open (0, 0) only: the second close had no tap behind it
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    scrollTo.mockClear();
    phone(false);
    Object.assign(phoneScroll, { armed: true, lane: "PKG", y: 99 });
    nav.path = "/PKG/inbox/m3";
    rerender(frame());
    nav.path = "/PKG/inbox";
    rerender(frame());
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("arriving at the list from another page, or from another company's tap, never scrolls", () => {
    phone(true);
    Object.assign(phoneScroll, { armed: true, lane: "PKG", y: 500 });
    nav.path = "/PKG";
    const { rerender } = render(frame());
    nav.path = "/PKG/inbox";
    rerender(frame());
    expect(scrollTo).not.toHaveBeenCalled();
    // a tap armed for NC does not move PKG's list
    Object.assign(phoneScroll, { armed: true, lane: "NC", y: 700 });
    nav.path = "/PKG/inbox/m1";
    rerender(frame());
    scrollTo.mockClear();
    nav.path = "/PKG/inbox";
    rerender(frame());
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("a frame that was hidden and shown again forgets the old state and disarms the tap (a page kept in the background)", () => {
    phone(true);
    nav.path = "/PKG/inbox/m1";
    const first = render(frame());
    Object.assign(phoneScroll, { armed: true, lane: "PKG", y: 800 });
    first.unmount(); // hide = the effects are cleaned up
    expect(phoneScroll.armed).toBe(false);
    nav.path = "/PKG/inbox";
    render(frame());
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe("the company list's row link", () => {
  it("marks the row whose mail is open, and keeps prefetch off", () => {
    nav.path = "/PKG/inbox/m%201%2F2";
    render(listRow("/PKG/inbox/m%201%2F2?filter=unread"));
    const a = screen.getByRole("link", { name: /Alpha Co plan/ });
    expect(a.getAttribute("aria-current")).toBe("true");
    expect(a.getAttribute("href")).toBe("/PKG/inbox/m%201%2F2?filter=unread");
  });
  it("is not marked when another mail or the list is open", () => {
    nav.path = "/PKG/inbox";
    render(listRow("/PKG/inbox/m1"));
    expect(screen.getByRole("link", { name: /Alpha Co plan/ }).getAttribute("aria-current")).toBeNull();
  });
  it("a tap from the list notes that the list is the previous entry (the mail's path, per lane) and arms the phone scroll", () => {
    nav.path = "/PKG/inbox";
    render(listRow("/PKG/inbox/m1?filter=unread"));
    tap();
    expect(listPrevIs("PKG", "/PKG/inbox/m1")).toBe(true);
    expect(phoneScroll.armed).toBe(true);
    expect(phoneScroll.lane).toBe("PKG");
  });
  it("a click while a MAIL is open (A then B) notes nothing: the previous entry is mail A, so the arrow is a link to the list", () => {
    nav.path = "/PKG/inbox/a";
    noteListPrev("PKG", "/PKG/inbox/a");
    render(listRow("/PKG/inbox/b"));
    tap();
    expect(listPrevIs("PKG", "/PKG/inbox/a")).toBe(false);
    expect(listPrevIs("PKG", "/PKG/inbox/b")).toBe(false);
  });
  it("the group list passes no Anchor: a plain link, no note", () => {
    nav.path = "/group/inbox";
    render(
      <ul>
        <InboxListRow row={row} href="/PKG/inbox/m1" when="9:00 AM" />
      </ul>,
    );
    const a = screen.getByRole("link", { name: /Alpha Co plan/ });
    expect(a.getAttribute("aria-current")).toBeNull();
    fireEvent.click(a);
    expect(listPrevIs("PKG", "/PKG/inbox/m1")).toBe(false);
    expect(phoneScroll.armed).toBe(false);
  });
});

describe("MailPaneTop", () => {
  it("'← Mail' goes back when the list is the previous entry reached by the row tap that opened this mail (and clears the note)", () => {
    nav.path = "/PKG/inbox/m1";
    noteListPrev("PKG", "/PKG/inbox/m1");
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox?filter=unread" />);
    expect(fireEvent.click(screen.getByTestId("mail-pane-back"))).toBe(false); // default prevented: router.back() instead of a new entry
    expect(nav.back).toHaveBeenCalledTimes(1);
    expect(listPrevIs("PKG", "/PKG/inbox/m1")).toBe(false);
  });
  it("is a plain link when there is no note: a hard load or reload, a second tab (the note is this document's memory only), Home's Open, a shared link", () => {
    nav.path = "/PKG/inbox/m1";
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox" />);
    expect(fireEvent.click(screen.getByTestId("mail-pane-back"))).toBe(true);
    noteListPrev("PKG", "/PKG/inbox/other"); // a note for another mail does not count
    expect(fireEvent.click(screen.getByTestId("mail-pane-back"))).toBe(true);
    expect(nav.back).not.toHaveBeenCalled();
  });
  it("the stale-note scenario: tap A, leave through the menu (A's pane stops being shown), reach A again by Home's Open: the arrow is a link, not back to Home", () => {
    nav.path = "/PKG/inbox/a";
    noteListPrev("PKG", "/PKG/inbox/a"); // the tap on row A
    const pane = render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox" />);
    pane.unmount(); // the menu to Home: the hidden pane's effects are cleaned up
    expect(listPrevIs("PKG", "/PKG/inbox/a")).toBe(false);
    nav.path = "/PKG/inbox/a"; // Home's "Open" (a link, not a row tap)
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox" />);
    expect(fireEvent.click(screen.getByTestId("mail-pane-back"))).toBe(true);
    expect(nav.back).not.toHaveBeenCalled();
  });
  it("a pane that stops being shown never drops another mail's note", () => {
    nav.path = "/PKG/inbox/a";
    const a = render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox" />);
    noteListPrev("PKG", "/PKG/inbox/b"); // B was tapped meanwhile
    a.unmount();
    expect(listPrevIs("PKG", "/PKG/inbox/b")).toBe(true);
  });
  it("'Close' is a link to the list with its query and never goes back", () => {
    nav.path = "/PKG/inbox/m1";
    noteListPrev("PKG", "/PKG/inbox/m1");
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox?mailbox=x" />);
    const close = screen.getByTestId("mail-pane-close");
    expect(close.getAttribute("href")).toBe("/PKG/inbox?mailbox=x");
    expect(close.className).toContain("max-lg:hidden");
    expect(screen.getByTestId("mail-pane-back").className).toContain("lg:hidden");
    fireEvent.click(close);
    expect(nav.back).not.toHaveBeenCalled();
  });
});

describe("T-361: the look of the Mail page", () => {
  it("both panes are cards with the same corner, border and background, each scrolling on its own", () => {
    nav.path = "/PKG/inbox";
    render(<InboxFrame list={<p>list</p>} reader={<p>reader</p>} />);
    const [list, reader] = [screen.getByTestId("inbox-list-pane"), screen.getByTestId("inbox-reader-pane")];
    for (const pane of [list, reader]) for (const c of ["rounded-card", "border", "border-border", "bg-card", "relative", "lg:overflow-y-auto", "min-h-0"]) expect(pane.className.split(" "), c).toContain(c);
    expect(screen.getByTestId("inbox-frame").className).toContain("lg:grid-rows-[minmax(0,1fr)]"); // one row: the tops on one line, both to the end of the window
  });
  it("Close is an ✕ link named 'Close'", () => {
    nav.path = "/PKG/inbox/m1";
    render(<MailPaneTop laneId="PKG" listHref="/PKG/inbox" />);
    expect(screen.getByRole("link", { name: "Close" }).textContent).toBe("✕");
  });
  it("the open row has the accent bar and the muted background through its link's aria-current; a row that is not open has hover only", () => {
    nav.path = "/PKG/inbox/m%201%2F2";
    render(listRow("/PKG/inbox/m%201%2F2"));
    const li = screen.getByRole("link", { name: /Alpha Co plan/ }).closest("li") as HTMLElement;
    expect(screen.getByRole("link", { name: /Alpha Co plan/ }).getAttribute("aria-current")).toBe("true");
    for (const c of ["before:w-[3px]", "before:bg-primary", "has-[a[aria-current=true]]:bg-muted", "has-[a[aria-current=true]]:before:block"]) expect(li.className, c).toContain(c);
    expect(screen.getByRole("link", { name: /Alpha Co plan/ }).className).toContain("hover:bg-muted");
  });
  it("the sender is bold when unread and the Important mark sits at the right of the subject line", () => {
    nav.path = "/PKG/inbox";
    render(
      <ul>
        <InboxListRow row={{ ...(row as object), isImportant: true } as never} href="/PKG/inbox/x" when="9:00 AM" Anchor={SelectableRowLink} />
      </ul>,
    );
    expect(screen.getByText("Ann", { exact: false }).className).toContain("font-semibold");
    expect(screen.getByText("Important").className).toContain("ml-auto");
  });
});
