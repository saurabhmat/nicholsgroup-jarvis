// @vitest-environment jsdom
// T-364, T-365: the Mail bar (labels, addresses, active entry from the address) and "at once": the context set on a click and cleared when the address moved, the row marking itself and the pane header drawn from the
// row, the filter's preview hiding rows (unread / important / mailbox), the read-ahead on intent, and nothing written to any storage. Synthetic data only.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "/PKG/inbox", search: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path, useSearchParams: () => new URLSearchParams(nav.search), useRouter: () => ({ back: vi.fn() }) }));

import { InboxBar } from "./inbox-bar";
import { InboxFrame } from "./inbox-frame";
import { InboxListRow } from "./inbox-row";
import { InboxScope } from "./inbox-scope";
import { MailSettled } from "./inbox-settled";
import { SelectableRowLink } from "./selectable-row-link";
import { clearListPrevNotes } from "@/lib/inbox-links";

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b2";
const BOXES = [{ connectionId: A, account: "ann@alpha.example.test" }, { connectionId: B, account: "ann@beta.example.test" }];
const mkRow = (id: string, subject: string, over: Record<string, unknown> = {}) => ({ messageId: id, subject, fromName: "Sam Sender", fromAddress: "sam@x.example.test", receivedAt: "2026-11-30T12:00:00Z", isRead: false, isImportant: false, hasAttachments: false, ...over }) as never;

beforeEach(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList) as typeof window.matchMedia;
  clearListPrevNotes();
  nav.path = "/PKG/inbox";
  nav.search = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Screen({ rows, boxes = BOXES }: { rows: unknown[]; boxes?: typeof BOXES }) {
  return (
    <InboxScope>
      <InboxBar mailboxes={boxes} />
      <InboxFrame
        list={
          <ul>
            {rows.map((r) => (
              <InboxListRow key={(r as { messageId: string }).messageId} row={r as never} href={`/PKG/inbox/${(r as { messageId: string }).messageId}`} when="9:00 AM" Anchor={SelectableRowLink} />
            ))}
          </ul>
        }
        reader={<p>server pane</p>}
      />
    </InboxScope>
  );
}

const views = () => within(screen.getByRole("navigation", { name: "Filter mail" }));

describe("the Mail bar", () => {
  it("one bar: the view control and the account control; labelled by domain, the full address as title and accessible name", () => {
    render(<Screen rows={[]} />);
    const views = within(screen.getByRole("navigation", { name: "Filter mail" })).getAllByRole("link");
    expect(views.map((l) => l.textContent)).toEqual(["All", "Unread", "Important", "Still waiting"]);
    expect(views.map((l) => l.getAttribute("href"))).toEqual(["/PKG/inbox", "/PKG/inbox?filter=unread", "/PKG/inbox?filter=important", "/PKG/inbox?view=waiting"]);
    const chips = screen.getAllByTestId("inbox-mailbox-chip");
    expect(chips.map((c) => c.textContent)).toEqual(["All", "alpha.example.test", "beta.example.test"]);
    expect(chips[1]?.getAttribute("title")).toBe("ann@alpha.example.test");
    expect(screen.getByRole("link", { name: "Mailbox ann@alpha.example.test" }).getAttribute("href")).toBe(`/PKG/inbox?mailbox=${A}`);
    expect(screen.getByText("Account")).toBeTruthy();
    expect(screen.getByTestId("inbox-bar").querySelectorAll("[data-testid=inbox-mailbox-chips]")).toHaveLength(1);
  });

  it("the full address labels the entry when the domain repeats", () => {
    render(<Screen rows={[]} boxes={[{ connectionId: A, account: "ann@alpha.example.test" }, { connectionId: B, account: "bob@alpha.example.test" }]} />);
    expect(screen.getAllByTestId("inbox-mailbox-chip").map((c) => c.textContent)).toEqual(["All", "ann@alpha.example.test", "bob@alpha.example.test"]);
  });

  it("no account control with fewer than two mailboxes, nor on 'Still waiting'", () => {
    render(<Screen rows={[]} boxes={[BOXES[0] as (typeof BOXES)[0]]} />);
    expect(screen.queryByTestId("inbox-mailbox-chips")).toBeNull();
    cleanup();
    nav.search = "view=waiting";
    render(<Screen rows={[]} />);
    expect(screen.queryByTestId("inbox-mailbox-chips")).toBeNull();
  });

  it("the active entries come from the address; an unknown mailbox in the address marks nothing", () => {
    nav.search = `filter=unread&mailbox=${B}`;
    render(<Screen rows={[]} />);
    expect(views().getByRole("link", { name: "Unread" }).getAttribute("aria-current")).toBe("page");
    expect(views().getByRole("link", { name: "All" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("link", { name: "Mailbox ann@beta.example.test" }).getAttribute("aria-current")).toBe("page");
    // the account links keep the view, the view links keep the mailbox
    expect(screen.getByRole("link", { name: "Mailbox ann@alpha.example.test" }).getAttribute("href")).toBe(`/PKG/inbox?filter=unread&mailbox=${A}`);
    expect(screen.getByRole("link", { name: "Important" }).getAttribute("href")).toBe(`/PKG/inbox?filter=important&mailbox=${B}`);
    cleanup();
    nav.search = "mailbox=00000000-0000-4000-8000-0000000000ff";
    render(<Screen rows={[]} />);
    expect(screen.getAllByTestId("inbox-mailbox-chip")[0]?.getAttribute("aria-current")).toBe("page"); // "All"
  });
});

describe("a filter click shows at once", () => {
  const rows = [mkRow("m1", "Plain read", { isRead: true }), mkRow("m2", "Unread one"), mkRow("m3", "Important one", { isRead: true, isImportant: true, connectionId: B })];
  it("marks the pressed entry in the same frame, shows a thin progress line, and narrows the rows on screen (CSS only); the address moving ends it", () => {
    const { rerender } = render(<Screen rows={rows} />);
    expect(screen.getAllByRole("listitem").map((l) => l.getAttribute("data-unread"))).toEqual(["false", "true", "false"]);
    expect(screen.getAllByRole("listitem").map((l) => l.getAttribute("data-important"))).toEqual(["false", "false", "true"]);
    const pane = screen.getByTestId("inbox-list-pane");
    expect(pane.getAttribute("data-preview")).toBeNull();
    expect(screen.queryByTestId("inbox-progress")).toBeNull();
    fireEvent.click(views().getByRole("link", { name: "Unread" }));
    expect(views().getByRole("link", { name: "Unread" }).getAttribute("aria-current")).toBe("page");
    expect(views().getByRole("link", { name: "All" }).getAttribute("aria-current")).toBeNull();
    expect(pane.getAttribute("data-preview")).toBe("unread");
    expect(pane.className).toContain("[&[data-preview=unread]_li[data-unread=false]]:hidden");
    expect(pane.className).toContain("[&[data-preview=important]_li[data-important=false]]:hidden");
    expect(screen.getByTestId("inbox-progress")).toBeTruthy();
    // the server's list arrives: the address moved
    nav.search = "filter=unread";
    rerender(<Screen rows={rows} />);
    expect(pane.getAttribute("data-preview")).toBeNull();
    expect(screen.queryByTestId("inbox-progress")).toBeNull();
  });

  it("a mailbox press hides the rows of the other mailboxes (a style that only hides, built from the person's own id)", () => {
    const { container } = render(<Screen rows={rows} />);
    expect(container.querySelector("style")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Mailbox ann@beta.example.test" }));
    const css = container.querySelector("style")?.textContent ?? "";
    expect(css).toContain(`:not([data-mailbox="${B}"])`);
    expect(css).toContain("display:none");
    expect(screen.getByRole("link", { name: "Mailbox ann@beta.example.test" }).getAttribute("aria-current")).toBe("page");
  });

  it("'Still waiting' is another list: only the mark and the line, no narrowing", () => {
    render(<Screen rows={rows} />);
    fireEvent.click(screen.getByRole("link", { name: "Still waiting" }));
    expect(screen.getByRole("link", { name: "Still waiting" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("inbox-list-pane").getAttribute("data-preview")).toBeNull();
    expect(screen.getByTestId("inbox-progress")).toBeTruthy();
  });
});

describe("a row click shows the mail at once", () => {
  const rows = [mkRow("m1", "Quarterly plan", { source: { provider: "microsoft", label: "Outlook · ann@beta.example.test", openLabel: "Open in Outlook", openUrl: null } }), mkRow("m2", "Second mail")];
  it("a plain click marks the frame open and draws the header from the ROW; the server's pane replaces it", () => {
    render(<Screen rows={rows} />);
    expect(screen.queryByTestId("mail-opening")).toBeNull();
    expect(screen.getByTestId("inbox-frame").getAttribute("data-open")).toBe("false");
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }));
    expect(screen.getByTestId("inbox-frame").getAttribute("data-open")).toBe("true");
    const pane = screen.getByTestId("mail-opening");
    expect(within(pane).getByTestId("mail-opening-subject").textContent).toBe("Quarterly plan");
    expect(within(pane).getByTestId("mail-opening-sender").textContent).toContain("Sam Sender");
    expect(within(pane).getByTestId("mail-opening-when").textContent).toBe("9:00 AM");
    expect(within(pane).getByTestId("mail-opening-source").textContent).toBe("Outlook · ann@beta.example.test");
    expect(within(pane).getByTestId("mail-opening-skeleton")).toBeTruthy(); // the text's placeholder: no body
    expect(screen.getByText("server pane")).toBeTruthy(); // still mounted underneath
  });

  it("the address moved to that mail: it stays until the server's pane arrives (MailSettled); moved elsewhere: gone", () => {
    const { rerender } = render(<Screen rows={rows} />);
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }));
    nav.path = "/PKG/inbox/m1";
    rerender(<Screen rows={rows} />);
    expect(screen.getByTestId("mail-opening")).toBeTruthy();
    cleanup();
    nav.path = "/PKG/inbox";
    const second = render(<Screen rows={rows} />);
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }));
    nav.path = "/PKG/inbox/other";
    second.rerender(<Screen rows={rows} />);
    expect(screen.queryByTestId("mail-opening")).toBeNull();
  });

  it("MailSettled ends it", () => {
    function Wrap({ settled }: { settled: boolean }) {
      return (
        <InboxScope>
          <InboxFrame list={<ul><InboxListRow row={rows[0] as never} href="/PKG/inbox/m1" when="9:00 AM" Anchor={SelectableRowLink} /></ul>} reader={settled ? <MailSettled /> : <p>loading</p>} />
        </InboxScope>
      );
    }
    const { rerender } = render(<Wrap settled={false} />);
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }));
    nav.path = "/PKG/inbox/m1";
    rerender(<Wrap settled={false} />);
    expect(screen.getByTestId("mail-opening")).toBeTruthy();
    rerender(<Wrap settled />);
    expect(screen.queryByTestId("mail-opening")).toBeNull();
  });

  it("a new-tab click (modifier key) opens nothing here; the open row's own click changes nothing", () => {
    render(<Screen rows={rows} />);
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }), { metaKey: true });
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }), { button: 1 });
    expect(screen.queryByTestId("mail-opening")).toBeNull();
    cleanup();
    nav.path = "/PKG/inbox/m1";
    render(<Screen rows={rows} />);
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }));
    expect(screen.queryByTestId("mail-opening")).toBeNull();
  });

  it("the links stay real links with their addresses", () => {
    render(<Screen rows={rows} />);
    expect(screen.getByRole("link", { name: /Quarterly plan/ }).getAttribute("href")).toBe("/PKG/inbox/m1");
  });

  it("nothing is written to any browser storage", () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    const cookie = vi.spyOn(document, "cookie", "set");
    render(<Screen rows={rows} />);
    fireEvent.click(views().getByRole("link", { name: "Unread" }));
    fireEvent.click(screen.getByRole("link", { name: /Quarterly plan/ }));
    expect(set).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });
});
