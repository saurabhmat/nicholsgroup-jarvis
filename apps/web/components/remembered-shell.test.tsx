// @vitest-environment jsdom
// T-387: the shell the browser draws while a company chosen in the company list loads, and the memory it is drawn from. Synthetic companies only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

let pathname = "/AA/finance";
const prefetch = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => ({ refresh: () => undefined, prefetch }) }));
vi.mock("@/lib/messages-activity-client", () => ({ dotSnapshot: () => false, refreshDot: async () => undefined, subscribeDot: () => () => undefined }));
vi.mock("@/lib/reply-draft-store", () => ({ clearAllDrafts: () => undefined }));

const { Shell } = await import("./shell");
const { ShellFallback } = await import("./shell-fallback");
const { clearSwitch, forgetShell, noteSwitch, recallShell, rememberGroupPages, rememberShell, SWITCH_NOTE_MS, watchCompanyList } = await import("@/lib/shell-memory");
const { groupScope, GROUP_FIXED_PAGES } = await import("@nichols/ui");
type NavKey = import("@nichols/ui").NavKey;

const LANES = [
  { laneId: "AA", name: "Alpha Co" },
  { laneId: "BB", name: "Beta Co" },
  { laneId: "CC", name: "Gamma Co" },
];
const BRAND = { wordmark: "Brand", product: "Portal" };
const signOut = async () => undefined;
const GROUP = { name: "Sample Group", href: "/group" };
const mainLinks = () => within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map((l) => l.textContent);
const summaries = () => [...document.querySelectorAll('[data-slot="lane-switcher"] summary')].map((s) => s.textContent);
const listLink = (name: string) => [...document.querySelectorAll<HTMLAnchorElement>('[data-slot="lane-switcher"] a')].find((a) => a.textContent === name) as HTMLAnchorElement;

beforeEach(() => {
  forgetShell();
  prefetch.mockClear();
  pathname = "/AA/finance";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the placeholder of the layouts", () => {
  it("with nothing remembered (a reload, a typed address) it is the static frame, as before", () => {
    render(<ShellFallback />);
    expect(screen.getByTestId("shell-fallback")).toBeTruthy();
    expect(screen.queryByTestId("shell-remembered")).toBeNull();
  });

  it("with a shell remembered but no choice made it is still the static frame (back and forward, a link in a page)", () => {
    rememberShell({ brand: BRAND, lanes: LANES, signOut, groupName: "Sample Group" }, { laneId: "AA", hiddenKeys: [] });
    render(<ShellFallback />);
    expect(screen.getByTestId("shell-fallback")).toBeTruthy();
  });

  it("after a choice of a company opened before: that company's own menu, its name in the list, the page skeleton, no static frame", () => {
    rememberShell({ brand: BRAND, lanes: LANES, signOut, groupName: "Sample Group", firstName: "Sam" }, { laneId: "BB", hiddenKeys: ["finance", "projects"] });
    rememberShell({ brand: BRAND, lanes: LANES, signOut, groupName: "Sample Group", firstName: "Sam" }, { laneId: "AA", hiddenKeys: [] });
    noteSwitch("/BB");
    render(<ShellFallback />);
    expect(screen.queryByTestId("shell-fallback")).toBeNull();
    expect(screen.getByTestId("shell-remembered")).toBeTruthy();
    expect(screen.getByTestId("page-skeleton")).toBeTruthy();
    expect(summaries()).toEqual(["Company: Beta Co", "Company: Beta Co"]);
    expect(mainLinks()).toContain("Home");
    expect(mainLinks()).toContain("Mail");
    expect(mainLinks()).not.toContain("Finance");
    expect(mainLinks()).not.toContain("Tasks");
    expect(document.querySelector('[data-slot="nav-placeholder"]')).toBeNull();
    // every menu link is the chosen company's, and Home is the selected entry
    expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").every((l) => (l.getAttribute("href") ?? "").startsWith("/BB"))).toBe(true);
    expect(screen.getByRole("navigation", { name: "Main" }).querySelector('[aria-current="page"]')?.textContent).toBe("Home");
    // the list still offers the group and every company, each at its Home
    expect([...(document.querySelector('[data-slot="lane-switcher"] ul') as HTMLElement).querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/group", "/AA", "/BB", "/CC"]);
  });

  it("after a choice of a company NOT opened in this tab: the entries a company can hide are placeholders, never links; Home and Settings are links", () => {
    rememberShell({ brand: BRAND, lanes: LANES, signOut }, { laneId: "AA", hiddenKeys: [] });
    noteSwitch("/CC");
    render(<ShellFallback />);
    expect(summaries()).toEqual(["Company: Gamma Co", "Company: Gamma Co"]);
    expect(mainLinks()).toContain("Home");
    expect(mainLinks()).toContain("Settings");
    for (const maybe of ["Finance", "Mail", "Teams", "Calendar", "Tasks"]) expect(mainLinks(), maybe).not.toContain(maybe);
    expect(document.querySelectorAll('[data-slot="nav-placeholder"]').length).toBeGreaterThan(0);
  });

  it("after a choice of the group: the group's fixed pages at once, its optional pages as placeholders until known, then as remembered", async () => {
    rememberShell({ brand: BRAND, lanes: LANES, signOut, groupName: "Sample Group" }, { laneId: "AA", hiddenKeys: [] });
    noteSwitch("/group");
    const first = render(<ShellFallback />);
    expect(summaries()).toEqual(["View: Sample Group", "View: Sample Group"]);
    expect(mainLinks()).toEqual(["Home", "Messages", "Contacts"]);
    expect(document.querySelectorAll('[data-slot="nav-placeholder"]').length).toBeGreaterThan(0);
    first.unmount();
    const pages: Promise<readonly NavKey[]> = Promise.resolve(["home", "inbox", "texts", "finance", "contacts"]);
    rememberGroupPages(pages);
    await act(async () => {
      await pages;
    });
    noteSwitch("/group");
    await act(async () => {
      render(<ShellFallback />);
    });
    expect(mainLinks()).toEqual(["Home", "Mail", "Messages", "Finance", "Contacts"]);
  });

  it("a person without the group view gets no remembered group shell; a company outside the list, or any other address, is never drawn", () => {
    rememberShell({ brand: BRAND, lanes: LANES, signOut }, { laneId: "AA", hiddenKeys: [] });
    for (const href of ["/group", "/ZZ", "/BB/finance", "/sign-in", "https://example.test/BB", "", null]) {
      noteSwitch(href);
      expect(recallShell(), String(href)).toBeNull();
    }
  });

  it("a choice is forgotten after its time, and when it is cleared", () => {
    vi.useFakeTimers();
    rememberShell({ brand: BRAND, lanes: LANES, signOut }, { laneId: "AA", hiddenKeys: [] });
    noteSwitch("/BB");
    expect(recallShell()?.pathname).toBe("/BB");
    vi.advanceTimersByTime(SWITCH_NOTE_MS + 1);
    expect(recallShell()).toBeNull();
    noteSwitch("/BB");
    clearSwitch();
    expect(recallShell()).toBeNull();
  });
});

describe("the real shell feeds the memory", () => {
  it("remembers itself, notes a plain click in the company list, and the placeholder then draws the chosen company", () => {
    const real = render(
      <Shell brand={BRAND} lanes={LANES} scope={{ kind: "lane", laneId: "AA" }} group={GROUP} hiddenKeys={["projects"]} signOut={signOut}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(recallShell()).toBeNull(); // nothing chosen yet
    const link = listLink("Beta Co");
    expect(link.getAttribute("href")).toBe("/BB"); // from Finance: the other company's Home
    link.addEventListener("click", (e) => e.preventDefault()); // jsdom has no navigation
    fireEvent.click(link);
    const shell = recallShell();
    expect(shell?.scope).toEqual({ kind: "lane", laneId: "BB" });
    expect(shell?.group).toEqual(GROUP);
    real.unmount();
    render(<ShellFallback />);
    expect(summaries()).toEqual(["Company: Beta Co", "Company: Beta Co"]);
  });

  it("a click that opens a new tab, and a click outside the list, note nothing", () => {
    render(
      <Shell brand={BRAND} lanes={LANES} scope={{ kind: "lane", laneId: "AA" }} signOut={signOut}>
        <a href="https://example.test/BB">Elsewhere</a>
      </Shell>,
    );
    const link = listLink("Beta Co");
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { metaKey: true });
    fireEvent.click(link, { button: 1 });
    const outside = screen.getByText("Elsewhere");
    outside.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(outside);
    expect(recallShell()).toBeNull();
  });

  it("a newly drawn shell uses up the choice", () => {
    rememberShell({ brand: BRAND, lanes: LANES, signOut }, { laneId: "AA", hiddenKeys: [] });
    noteSwitch("/BB");
    pathname = "/BB";
    render(
      <Shell brand={BRAND} lanes={LANES} scope={{ kind: "lane", laneId: "BB" }} signOut={signOut}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(recallShell()).toBeNull();
  });

  it("reads the other Homes ahead once, when the pointer or the focus reaches the list; never the open company's own", () => {
    render(
      <Shell brand={BRAND} lanes={LANES} scope={{ kind: "lane", laneId: "AA" }} group={GROUP} signOut={signOut}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(prefetch).not.toHaveBeenCalled();
    fireEvent.pointerOver(screen.getByText("Content"));
    expect(prefetch).not.toHaveBeenCalled();
    const summary = document.querySelector('[data-slot="lane-switcher"] summary') as HTMLElement;
    fireEvent.pointerOver(summary);
    fireEvent.focusIn(summary);
    fireEvent.touchStart(summary);
    expect(prefetch.mock.calls.map((c) => c[0])).toEqual(["/group", "/BB", "/CC"]);
  });

  it("in the group view the Homes read ahead are the companies'", () => {
    pathname = "/group/finance";
    render(
      <Shell brand={BRAND} lanes={LANES} scope={groupScope("Sample Group", GROUP_FIXED_PAGES)} signOut={signOut}>
        <h1>Content</h1>
      </Shell>,
    );
    fireEvent.focusIn(document.querySelector('[data-slot="lane-switcher"] summary') as HTMLElement);
    expect(prefetch.mock.calls.map((c) => c[0])).toEqual(["/AA", "/BB", "/CC"]);
  });

  it("a failing read-ahead never breaks the page", () => {
    const stop = watchCompanyList(document, ["/BB"], () => {
      throw new Error("offline");
    });
    document.body.innerHTML = '<details data-slot="lane-switcher"><summary>x</summary></details>';
    expect(() => fireEvent.pointerOver(document.querySelector("summary") as HTMLElement)).not.toThrow();
    stop();
  });
});
