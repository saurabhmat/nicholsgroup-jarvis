import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { AppShell } from "./app-shell";
import { LaneSwitcher } from "./lane-switcher";

const BRAND = { wordmark: "Brand", product: "Jarvis · Executive Portal" };
const ONE = [{ laneId: "PKG", name: "Pub K Group" }];
const TWO = [...ONE, { laneId: "APK", name: "Ask Pub K" }];
const noop = () => undefined;

function shell(over: Partial<Parameters<typeof AppShell>[0]> = {}) {
  return render(
    <AppShell brand={BRAND} lanes={ONE} scope={{ kind: "lane", laneId: "PKG" }} pathname="/PKG" signOut={noop} {...over}>
      <h1>Content</h1>
    </AppShell>,
  );
}

describe("AppShell", () => {
  it("T-346: shows the side menu with Mail, Teams and Messages under the parent Messages, linked inside the current lane", () => {
    shell();
    const nav = screen.getByRole("navigation", { name: "Main" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Home", "Mail", "Teams", "Messages", "Calendar", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Settings"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/PKG", "/PKG/inbox", "/PKG/messages", "/PKG/texts", "/PKG/calendar", "/PKG/claude", "/PKG/chatgpt", "/PKG/finance", "/PKG/projects", "/PKG/contacts", "/PKG/settings"]);
    // the parent is a summary of a disclosure, not a link
    const group = nav.querySelector("details[data-slot=nav-group]") as HTMLDetailsElement;
    expect(group.querySelector("summary")?.textContent).toBe("Messages");
    expect(within(group).getAllByRole("link").map((l) => l.textContent)).toEqual(["Mail", "Teams", "Messages"]);
    expect(nav.querySelectorAll("details[data-slot=nav-group]")).toHaveLength(1);
    expect(group.querySelector("summary svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(group.querySelector("summary")?.hasAttribute("aria-current")).toBe(false);
    expect(group.querySelector("ul")?.querySelector("a")?.className).toContain("pl-6"); // indented one step
  });

  it("T-271: Get started, Approvals and Assistant have no menu entry; Settings is selected while one of them is open", () => {
    for (const path of ["/PKG/onboarding", "/PKG/approvals", "/PKG/assistant"]) {
      const { unmount } = shell({ pathname: path });
      const nav = screen.getByRole("navigation", { name: "Main" });
      expect(within(nav).queryByRole("link", { name: /Get started|AI brain|Approvals|Assistant|Ask/ })).toBeNull();
      expect(within(nav).getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
      expect(within(nav).getAllByRole("link").filter((l) => l.hasAttribute("aria-current"))).toHaveLength(1);
      // on the phone they sit under More
      expect(within(screen.getByRole("navigation", { name: "Tabs" })).getByRole("link", { name: "More" }).getAttribute("aria-current")).toBe("page");
      unmount();
    }
  });

  it("T-387 (was T-271: kept the page): the company switcher opens the other company's Home from a page and from a page under Settings", () => {
    for (const [path, gone] of [["/PKG/claude", "/APK/claude"], ["/PKG/approvals", "/APK/approvals"], ["/PKG/finance", "/APK/finance"]] as const) {
      const { container, unmount } = shell({ lanes: TWO, pathname: path });
      const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
      expect(hrefs).not.toContain(gone);
      for (const list of container.querySelectorAll('[data-slot="lane-switcher"] ul')) expect([...list.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/PKG", "/APK"]);
      unmount();
    }
  });

  it("has no Search, Commitments or All companies entry anywhere", () => {
    const { container } = shell({ lanes: TWO });
    const text = container.textContent ?? "";
    for (const hidden of ["Search", "Commitments", "All companies"]) expect(text).not.toContain(hidden);
  });

  it("marks the selected entry and shows the wordmark, star and product line", () => {
    const { container } = shell({ pathname: "/PKG/finance" });
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Finance" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Home" }).hasAttribute("aria-current")).toBe(false);
    const side = container.querySelector("[data-slot=side-menu]");
    expect(side?.textContent).toContain("Brand");
    expect(side?.textContent).toContain("Jarvis · Executive Portal");
    expect(side?.querySelector("svg")).not.toBeNull();
  });

  // T-240: no visual test here, so the structure is pinned: nothing on the brand truncates, clips or forbids wrapping, the star keeps its size,
  // the side menu keeps its width, and the colours are tokens (light and dark come from the --sidebar-* variables).
  it("the brand is not clipped: wraps instead of truncating, star keeps its size, side menu keeps its width", () => {
    const { container } = shell({ pathname: "/PKG" });
    const side = container.querySelector("[data-slot=side-menu]") as HTMLElement;
    const brand = side.querySelector("[data-slot=brand]") as HTMLElement;
    for (const el of [brand, ...Array.from(brand.querySelectorAll("*"))]) {
      const cls = el.getAttribute("class") ?? "";
      expect(cls).not.toMatch(/\b(truncate|text-ellipsis|overflow-hidden|whitespace-nowrap|line-clamp-\d|max-w-)/);
    }
    expect(brand.className).toContain("overflow-visible");
    expect(brand.querySelector("[data-slot=brand-wordmark]")?.className).toContain("break-words");
    expect(brand.querySelector("[data-slot=brand-product]")?.className).toContain("break-words");
    expect(brand.querySelector("svg")?.getAttribute("class")).toContain("shrink-0");
    expect(brand.querySelector("p")?.className).toMatch(/leading-tight/); // room for descenders
    expect(side.className).toMatch(/\bw-60\b/);
    expect(side.className).toMatch(/\bmin-w-60\b/);
    expect(side.className).toMatch(/\bbg-sidebar\b/);
    expect(brand.querySelector("p")?.className).toContain("text-sidebar-strong");
    expect(brand.querySelector("[data-slot=brand-product]")?.className).toContain("text-sidebar-section");
  });

  it("T-346: has the iPhone tabs Home, Messages, Calendar, Claude, More and no back link", () => {
    shell({ pathname: "/PKG/claude" });
    const tabs = screen.getByRole("navigation", { name: "Tabs" });
    const links = within(tabs).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Home", "Messages", "Calendar", "Claude", "More"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/PKG", "/PKG/inbox", "/PKG/calendar", "/PKG/claude", "/PKG/more"]);
    expect(within(tabs).getByRole("link", { name: "Claude" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryByText(/‹|Back/)).toBeNull();
  });

  it("T-265: hiddenKeys drops the entries a company does not use from the side menu and the phone tabs; Home, Settings and More stay", () => {
    shell({ hiddenKeys: ["finance", "approvals", "assistant", "projects", "onboarding", "home", "settings"] });
    const menu = within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link");
    expect(menu.map((l) => l.textContent)).toEqual(["Home", "Mail", "Teams", "Messages", "Calendar", "Claude", "ChatGPT", "Contacts", "Settings"]); // home and settings cannot be hidden
    const tabs = within(screen.getByRole("navigation", { name: "Tabs" })).getAllByRole("link");
    expect(tabs.map((l) => l.textContent)).toEqual(["Home", "Messages", "Calendar", "Claude", "More"]);
  });

  it("T-265 / T-346: a company without mail or calendar loses those entries; the Messages tab and the parent stay while Teams or Messages is shown", () => {
    shell({ hiddenKeys: ["inbox", "calendar"] });
    expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Teams", "Messages", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Settings"]);
    const tabs = within(screen.getByRole("navigation", { name: "Tabs" })).getAllByRole("link");
    expect(tabs.map((l) => l.textContent)).toEqual(["Home", "Messages", "Claude", "More"]);
    expect(tabs[1]?.getAttribute("href")).toBe("/PKG/messages"); // Mail is hidden: the tab opens the first page that is shown
  });

  it("T-346: with hiddenKeys messages the parent keeps Mail and Messages; with inbox and messages hidden only Messages (D-109 (a)); with all three the parent and the tab are gone", () => {
    const { unmount } = shell({ hiddenKeys: ["messages"] });
    let group = screen.getByRole("navigation", { name: "Main" }).querySelector("details[data-slot=nav-group]") as HTMLElement;
    expect(within(group).getAllByRole("link").map((l) => l.textContent)).toEqual(["Mail", "Messages"]);
    unmount();
    const second = shell({ hiddenKeys: ["inbox", "messages"] });
    group = screen.getByRole("navigation", { name: "Main" }).querySelector("details[data-slot=nav-group]") as HTMLElement;
    expect(within(group).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([["Messages", "/PKG/texts"]]);
    expect(group.querySelector("summary")?.textContent).toBe("Messages");
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Messages", "Calendar", "Claude", "More"]);
    second.unmount();
    shell({ hiddenKeys: ["inbox", "messages", "texts"] });
    expect(screen.getByRole("navigation", { name: "Main" }).querySelector("details")).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).queryByRole("link", { name: "Messages" })).toBeNull();
  });

  it("T-265: no hiddenKeys, no change", () => {
    shell({ hiddenKeys: [] });
    expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link")).toHaveLength(11);
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).getAllByRole("link")).toHaveLength(5);
  });

  it("renders the optional menu extra (theme control) in the side menu", () => {
    shell({ menuExtra: <button type="button">Theme</button> });
    expect(within(screen.getByRole("complementary")).getByRole("button", { name: "Theme" })).toBeTruthy();
  });

  it("selects More for the entries that live under it", () => {
    shell({ pathname: "/PKG/settings" });
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).getByRole("link", { name: "More" }).getAttribute("aria-current")).toBe("page");
  });

  it("T-271: the menu carries no badge or count (the approvals count and the setup badge left with their entries)", () => {
    const { container } = shell();
    expect(screen.queryByLabelText(/pending/)).toBeNull();
    expect(container.querySelector("[data-testid=onboarding-badge]")).toBeNull();
  });

  it("limits the content width with the token and renders the page content", () => {
    shell();
    const main = screen.getByRole("main");
    expect(main.className).toContain("max-w-content");
    expect(within(main).getByRole("heading", { name: "Content" })).toBeTruthy();
  });

  it("uses token classes only (no hard-coded colours)", () => {
    const { container } = shell({ lanes: TWO });
    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgb\(|\bbg-(?:white|black|gray|slate|blue|red)\b|text-(?:white|black|gray|slate)\b/);
  });
});

describe("AppShell navAccessory (T-290, T-346)", () => {
  const accessory = (key: string) => <span data-testid={`acc-${key}`} />;

  it("draws what the app returns at the end of the Teams entry, on the group summary and on the Messages tab; never on More; the labels stay what they were", () => {
    shell({ navAccessory: (key) => (key === "messages" || key === "conversations" || key === "more" ? accessory(key) : null) });
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByTestId("acc-messages").closest("a")?.getAttribute("href")).toBe("/PKG/messages");
    // the summary's own mark is hidden while the group is open (CSS), and drawn inside the summary
    const mark = within(nav).getByTestId("acc-conversations");
    expect(mark.closest("summary")).not.toBeNull();
    expect(mark.parentElement?.className).toContain("group-open:hidden");
    expect(within(nav).queryByTestId("acc-more")).toBeNull();
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Mail", "Teams", "Messages", "Calendar", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Settings"]);
    const tabs = screen.getByRole("navigation", { name: "Tabs" });
    expect(within(tabs).getByTestId("acc-conversations").closest("a")?.getAttribute("href")).toBe("/PKG/inbox");
    expect(within(tabs).queryByTestId("acc-more")).toBeNull();
    expect(within(tabs).queryByTestId("acc-messages")).toBeNull();
  });

  it("is asked for messages and conversations (menu surface, then tab surface), and never for more", () => {
    const asked: [string, string | undefined][] = [];
    shell({ navAccessory: (key, surface) => (asked.push([key, surface]), null) });
    expect(asked.map((a) => a[0])).toContain("messages");
    expect(asked).toContainEqual(["conversations", "menu"]);
    expect(asked).toContainEqual(["conversations", "tab"]);
    expect(asked).toContainEqual(["messages", "menu"]);
    expect(asked.map((a) => a[0])).not.toContain("more");
  });

  it("is asked only for entries that are shown: a company that hides Teams never gets the accessory call for it", () => {
    const asked: string[] = [];
    shell({ hiddenKeys: ["messages"], navAccessory: (key) => (asked.push(key), null) });
    expect(asked).not.toContain("messages");
    expect(asked).toContain("conversations");
  });

  it("is optional: without it nothing changes", () => {
    shell();
    expect(screen.queryByTestId("acc-messages")).toBeNull();
  });
});

describe("the Messages group: selection, disclosure and the phone switch (T-346)", () => {
  const SELECTED: [string, string][] = [
    ["/PKG/inbox", "Mail"],
    ["/PKG/inbox/abc123", "Mail"],
    ["/PKG/messages", "Teams"],
    ["/PKG/messages/", "Teams"],
    ["/PKG/texts", "Messages"],
  ];

  it.each(SELECTED)("%s: only %s is selected, the group is open", (path, label) => {
    shell({ pathname: path });
    const nav = screen.getByRole("navigation", { name: "Main" });
    const current = within(nav).getAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page");
    expect(current.map((l) => l.textContent)).toEqual([label]);
    const details = nav.querySelector("details[data-slot=nav-group]") as HTMLDetailsElement;
    expect(details.open).toBe(true);
    expect(details.querySelector("summary")?.hasAttribute("aria-current")).toBe(false);
    // the Messages tab is the selected tab on all three pages
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).getByRole("link", { name: "Messages" }).getAttribute("aria-current")).toBe("page");
  });

  it.each(["/PKG", "/PKG/calendar", "/PKG/finance", "/PKG/settings", "/PKG/approvals", "/PKG/more"])("%s: the group is closed and nothing in it is selected", (path) => {
    shell({ pathname: path });
    const details = screen.getByRole("navigation", { name: "Main" }).querySelector("details[data-slot=nav-group]") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getAllByRole("link").some((l) => l.hasAttribute("aria-current"))).toBe(false);
  });

  it("the disclosure is native: a summary inside details, the summary is in the tab order, the children are ordinary links", () => {
    shell({ pathname: "/PKG/calendar" });
    const details = screen.getByRole("navigation", { name: "Main" }).querySelector("details") as HTMLDetailsElement;
    const summary = details.querySelector(":scope > summary") as HTMLElement;
    expect(summary).not.toBeNull();
    expect(summary.getAttribute("tabindex")).toBeNull(); // natively focusable, not removed from the order
    expect(summary.getAttribute("role")).toBeNull();
    expect(details.querySelector("[tabindex]")).toBeNull();
    expect(within(details).getAllByRole("link")).toHaveLength(3);
  });

  it("the switch is drawn at the top of main (phone only) on the three list pages, with the current page marked and 44 px targets that wrap", () => {
    for (const [path, label] of [["/PKG/inbox", "Mail"], ["/PKG/messages", "Teams"], ["/PKG/texts", "Messages"]] as const) {
      const { unmount } = shell({ pathname: path });
      const main = screen.getByRole("main");
      const sw = main.querySelector("nav[data-slot=group-switch]") as HTMLElement;
      expect(sw, path).not.toBeNull();
      expect(sw.getAttribute("aria-label")).toBe("Messages");
      expect(sw.className).toContain("md:hidden");
      expect(sw.className).toContain("flex-wrap");
      expect(main.firstElementChild).toBe(sw); // before the page content
      const links = within(sw).getAllByRole("link");
      expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([["Mail", "/PKG/inbox"], ["Teams", "/PKG/messages"], ["Messages", "/PKG/texts"]]);
      expect(links.filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent)).toEqual([label]);
      for (const l of links) expect(l.className).toContain("min-h-11");
      expect(sw.className).not.toMatch(/overflow-x|snap-x/);
      unmount();
    }
  });

  it("the switch is not drawn on a mail open full screen, on other pages, or with only one shown page", () => {
    for (const path of ["/PKG/inbox/abc123", "/PKG", "/PKG/calendar", "/PKG/messages/x"]) {
      const { unmount } = shell({ pathname: path });
      expect(screen.getByRole("main").querySelector("[data-slot=group-switch]"), path).toBeNull();
      unmount();
    }
    shell({ pathname: "/PKG/texts", hiddenKeys: ["inbox", "messages"] });
    expect(screen.getByRole("main").querySelector("[data-slot=group-switch]")).toBeNull();
  });

  it("the switch lists only the shown pages", () => {
    shell({ pathname: "/PKG/inbox", hiddenKeys: ["messages"] });
    const sw = screen.getByRole("main").querySelector("nav[data-slot=group-switch]") as HTMLElement;
    expect(within(sw).getAllByRole("link").map((l) => l.textContent)).toEqual(["Mail", "Messages"]);
  });

  it("More lists no Teams row: the Messages tab covers it (the More tab stays unselected on the three pages)", () => {
    shell({ pathname: "/PKG/messages" });
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).getByRole("link", { name: "More" }).hasAttribute("aria-current")).toBe(false);
  });
});

describe("LaneSwitcher", () => {
  it("is a static label with one lane", () => {
    const { container } = render(<LaneSwitcher lanes={ONE} currentLaneId="PKG" />);
    expect(screen.getByText("Pub K Group")).toBeTruthy();
    expect(container.querySelector("a")).toBeNull();
  });

  it("lists exactly the lanes it is given, each linking to that company's Home (T-387)", () => {
    render(<LaneSwitcher lanes={TWO} currentLaneId="PKG" />);
    const links = screen.getAllByRole("link", { hidden: true });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/PKG", "/APK"]);
    expect(screen.queryByText("Nichols Law")).toBeNull();
    expect(links[0]?.getAttribute("aria-current")).toBe("true");
  });

  it("marks the company list as a floating menu, so the app closes it (T-304); the one-company label is not a menu", () => {
    const many = render(<LaneSwitcher lanes={TWO} currentLaneId="PKG" />);
    const list = many.container.querySelector('details[data-slot="lane-switcher"]');
    expect(list?.hasAttribute("data-menu")).toBe(true);
    many.unmount();
    const one = render(<LaneSwitcher lanes={ONE} currentLaneId="PKG" />);
    expect(one.container.querySelector("[data-menu]")).toBeNull();
  });

  it("never lists an All companies option", () => {
    render(<LaneSwitcher lanes={TWO} currentLaneId="PKG" />);
    expect(screen.queryByText(/all companies/i)).toBeNull();
  });
});

describe("the disclosure follows navigation (T-346 review)", () => {
  const withPath = (pathname: string) => (
    <AppShell brand={BRAND} lanes={ONE} scope={{ kind: "lane", laneId: "PKG" }} pathname={pathname} signOut={noop}>
      <h1>Content</h1>
    </AppShell>
  );
  const group = () => screen.getByRole("navigation", { name: "Main" }).querySelector("details[data-slot=nav-group]") as HTMLDetailsElement;

  it("A: closed by hand on Mail, then a link to Teams: the group is open again (a child page is active)", () => {
    const { rerender } = render(withPath("/PKG/inbox"));
    group().open = false; // the person closes it
    expect(group().open).toBe(false);
    rerender(withPath("/PKG/messages"));
    expect(group().open).toBe(true);
  });

  it("B: opened by hand on Home, then Calendar: the group is closed again", () => {
    const { rerender } = render(withPath("/PKG"));
    group().open = true;
    rerender(withPath("/PKG/calendar"));
    expect(group().open).toBe(false);
  });

  it("a query-only change (same page, the pathname does not change) and the same page with a mail id keep the person's toggle", () => {
    const { rerender } = render(withPath("/PKG/messages"));
    group().open = false;
    rerender(withPath("/PKG/messages")); // ?chat=... changes the query only: the pathname is the same
    expect(group().open).toBe(false);
    rerender(withPath("/PKG/inbox"));
    expect(group().open).toBe(true); // another page of the group: default again
    group().open = false;
    rerender(withPath("/PKG/inbox/abc123")); // the same page (Mail)
    expect(group().open).toBe(false);
  });
});
