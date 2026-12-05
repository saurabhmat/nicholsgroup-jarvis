// @vitest-environment jsdom
// T-366: Claire's button and window. Nothing is written to browser storage; a second mount starts empty.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

let path = "/PKG";
vi.mock("next/navigation", () => ({ usePathname: () => path, useRouter: () => ({ refresh: vi.fn() }) }));
import { ClaireLauncher } from "./claire-launcher";

const sse = (events: object[]) => new Response(events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

beforeEach(() => {
  path = "/PKG";
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ui = () => <ClaireLauncher laneId="PKG" sources={["Email", "Calendar"]} />;

describe("Claire's button", () => {
  it("is drawn on Home when closed, not on another page", () => {
    const { rerender } = render(ui());
    expect(screen.getByRole("button", { name: "Open Claire" }).getAttribute("aria-expanded")).toBe("false");
    path = "/PKG/inbox";
    rerender(ui());
    expect(screen.queryByRole("button", { name: "Open Claire" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the window with the header and suggestions, in the writing box, and loads the chat only then", async () => {
    render(ui());
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    const dialog = await screen.findByRole("dialog", { name: "Claire" });
    expect(dialog.textContent).toContain("Your mail and calendar");
    expect(screen.getByRole("button", { name: "Close Claire" }).getAttribute("aria-expanded")).toBe("true");
    const box = (await screen.findByPlaceholderText("Ask Claire…")) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(screen.getByRole("button", { name: "My important emails" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "What needs my attention today?" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "What's on my calendar today?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Set up my brain" })).toBeNull();
  });

  it("stays open, with its button, after the path changes; Escape closes and the focus returns to the button", async () => {
    const { rerender } = render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    await screen.findByRole("dialog", { name: "Claire" });
    path = "/PKG/inbox/m_1";
    rerender(ui());
    expect(screen.getByRole("dialog", { name: "Claire" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close Claire" })).toBeTruthy();
    path = "/PKG";
    rerender(ui());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open Claire" })));
  });

  it("the Close button closes it", async () => {
    render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    await screen.findByRole("dialog", { name: "Claire" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Open Claire" })).toBeTruthy();
  });

  it("a second mount starts empty, and nothing is written to browser storage", async () => {
    const setters = [vi.spyOn(Storage.prototype, "setItem"), vi.spyOn(document, "cookie", "set")];
    const fetchSpy = vi.fn(async () => sse([{ type: "text.delta", text: "Hello from the first mount" }, { type: "message.done" }]));
    vi.stubGlobal("fetch", fetchSpy);
    const first = render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    fireEvent.change(await screen.findByPlaceholderText("Ask Claire…"), { target: { value: "hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await screen.findByText("Hello from the first mount");
    first.unmount();
    render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    await screen.findByPlaceholderText("Ask Claire…");
    expect(screen.queryByText("Hello from the first mount")).toBeNull();
    expect(screen.getByRole("button", { name: "My important emails" })).toBeTruthy();
    for (const s of setters) expect(s).not.toHaveBeenCalled();
  });

  it("New chat clears the conversation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse([{ type: "text.delta", text: "An answer" }, { type: "message.done" }])));
    render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    fireEvent.change(await screen.findByPlaceholderText("Ask Claire…"), { target: { value: "hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await screen.findByText("An answer");
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(screen.queryByText("An answer")).toBeNull());
  });
});

describe("mail rows", () => {
  const mail = [
    { type: "text.delta", text: "Here are your important emails." },
    {
      type: "citations",
      citations: [
        { kind: "email", label: "Board pack <b>x</b>", url: "/PKG/inbox/m_1", detail: "Dana <i>S</i> · Tue, Nov 10, 8:05 AM", asOf: "2026-11-10T13:05:00Z", freshness: "cached", tool: "list_recent_mail" },
        { kind: "email", label: "Lunch", url: "javascript:alert(1)", detail: "Eli · Mon, Nov 9, 1:00 PM", asOf: "2026-11-10T13:05:00Z", freshness: "cached", tool: "list_recent_mail" },
        { kind: "calendar", label: "Calendar", url: "/PKG/calendar", asOf: "2026-11-10T13:05:00Z", freshness: "cached", tool: "list_meetings" },
      ],
    },
    { type: "message.done" },
  ];
  async function ask() {
    vi.stubGlobal("fetch", vi.fn(async () => sse(mail)));
    render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    fireEvent.click(await screen.findByRole("button", { name: "My important emails" }));
    return screen.findByTestId("assistant-mail-list");
  }

  it("draws a titled list: one linked row per mail, sender, subject and time as text; markup stays text; other kinds keep chips", async () => {
    const list = await ask();
    expect(list.querySelector("h3")?.textContent).toBe("Emails");
    const row = screen.getByRole("link", { name: /Board pack/ });
    expect(row.getAttribute("href")).toBe("/PKG/inbox/m_1");
    expect(row.textContent).toContain("Board pack <b>x</b>");
    expect(row.textContent).toContain("Dana <i>S</i>");
    expect(row.textContent).toContain("Tue, Nov 10, 8:05 AM");
    expect(row.querySelector("b, i")).toBeNull();
    expect(list.querySelectorAll("a")).toHaveLength(1); // an address that is not in-app is not a link
    expect(screen.getByRole("list", { name: "Sources" }).textContent).toContain("Calendar");
  });

  it("T-367: an unread mail's subject is bold, a read one is not; the provider's https link opens in a new tab without a referrer; a javascript: address is no link", async () => {
    const rows = [
      { kind: "email", label: "Unread one", url: "/PKG/inbox/m_1", detail: "Dana · Tue", unread: true, asOf: "2026-11-10T13:05:00Z", freshness: "live", tool: "search_mail" },
      { kind: "email", label: "Read one", url: "https://mail.google.com/mail/?authuser=me%40example.test#all/18c3", detail: "Eli · Mon", asOf: "2026-11-10T13:05:00Z", freshness: "live", tool: "search_mail" },
      { kind: "email", label: "Bad one", url: "javascript:alert(1)", detail: "Pat · Mon", asOf: "2026-11-10T13:05:00Z", freshness: "live", tool: "search_mail" },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => sse([{ type: "text.delta", text: "Found." }, { type: "citations", citations: rows }, { type: "message.done" }])));
    render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Open Claire" }));
    fireEvent.click(await screen.findByRole("button", { name: "My important emails" }));
    const list = await screen.findByTestId("assistant-mail-list");
    expect(screen.getByText("Unread one").className).toContain("font-semibold");
    expect(screen.getByText("Read one").className).not.toContain("font-semibold");
    const ext = screen.getByRole("link", { name: /Read one/ });
    expect(ext.getAttribute("target")).toBe("_blank");
    expect(ext.getAttribute("rel")).toBe("noopener noreferrer");
    expect(list.querySelectorAll("a")).toHaveLength(2);
    expect(list.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it("a click on a row closes the window on a narrow screen, and leaves it open on a wide one", async () => {
    const matches = vi.fn(() => true);
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: matches(), media: q, addEventListener() {}, removeEventListener() {} }));
    await ask();
    const link = screen.getByRole("link", { name: /Board pack/ });
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    matches.mockReturnValue(false);
    await ask();
    const link2 = screen.getByRole("link", { name: /Board pack/ });
    link2.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link2);
    expect(screen.getByRole("dialog", { name: "Claire" })).toBeTruthy();
  });
});
