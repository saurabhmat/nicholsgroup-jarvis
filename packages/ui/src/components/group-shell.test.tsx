// T-307 (spec 10, 14, 16 tests 2, 3, 21): the group entry of the company list, the shell scope, the group side menu and the iPhone tabs. Synthetic names only.
import { describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { AppShell } from "./app-shell";
import { LaneSwitcher } from "./lane-switcher";
import { activeKeyFor, activeKeyIn, GROUP_FIXED_PAGES, GROUP_MENU_PAGES, GROUP_PAGES, groupScope, groupSegments, scopeHref, type NavKey } from "../lib/nav";

const BRAND = { wordmark: "Brand", product: "Jarvis · Executive Portal" };
const ONE = [{ laneId: "AA", name: "Alpha Co" }];
const TWO = [...ONE, { laneId: "BB", name: "Beta Co" }];
const noop = () => undefined;
const GROUP = { name: "Sample Group", href: "/group", current: false };
const GROUP_SCOPE = groupScope("Sample Group");
const hrefs = (root: HTMLElement) => [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));

describe("nav helpers", () => {
  it("scopeHref builds company and group links", () => {
    expect(scopeHref({ kind: "lane", laneId: "AA" })).toBe("/AA");
    expect(scopeHref({ kind: "lane", laneId: "AA" }, "finance")).toBe("/AA/finance");
    expect(scopeHref(GROUP_SCOPE)).toBe("/group");
    expect(scopeHref(GROUP_SCOPE, "contacts")).toBe("/group/contacts");
  });
  it("activeKeyIn matches whole segments under a base", () => {
    expect(activeKeyIn("/group", "/group")).toBe("home");
    expect(activeKeyIn("/group", "/group/contacts")).toBe("contacts");
    expect(activeKeyIn("/group", "/group/more")).toBe("more");
    expect(activeKeyIn("/group", "/groupX")).toBeNull();
    expect(activeKeyIn("/group", "/AA/contacts")).toBeNull();
    expect(activeKeyFor(GROUP_SCOPE, "/group/contacts")).toBe("contacts");
    expect(activeKeyFor({ kind: "lane", laneId: "AA" }, "/AA/finance")).toBe("finance");
  });
  it("the group has Home and Contacts in version 1, and Calendar (T-312), Teams (T-315), Mail (T-313), Finance (T-314) and the Messages placeholder (T-346) in side menu order", () => {
    expect(GROUP_PAGES).toEqual(["home", "inbox", "messages", "texts", "calendar", "finance", "projects", "contacts"]);
    expect(groupSegments()).toEqual(["", "inbox", "messages", "texts", "calendar", "finance", "projects", "contacts"]);
    expect(GROUP_FIXED_PAGES).toEqual(["home", "messages", "contacts"]); // T-401: Messages is always shown
    expect(GROUP_MENU_PAGES).toEqual(["home", "messages", "calendar", "finance", "projects", "contacts"]); // T-401: one Messages entry in place of Mail, Teams and Messages
  });
});

describe("LaneSwitcher with the group item", () => {
  const sw = (props: Partial<Parameters<typeof LaneSwitcher>[0]> = {}) => render(<LaneSwitcher lanes={TWO} currentLaneId="AA" group={GROUP} {...props} />);

  it("lists the group FIRST, then the companies in their order (test 2)", () => {
    const { container } = sw();
    const items = within(container.querySelector("ul") as HTMLElement).getAllByRole("link");
    expect(items.map((a) => a.textContent)).toEqual(["Sample Group", "Alpha Co", "Beta Co"]);
    expect(items.map((a) => a.getAttribute("href"))).toEqual(["/group", "/AA", "/BB"]);
  });

  it("on a company page the summary is the company's name and that company is current", () => {
    const { container } = sw();
    expect(container.querySelector("summary")?.textContent).toBe("Company: Alpha Co");
    expect(container.querySelectorAll("[aria-current]")).toHaveLength(1);
    expect(container.querySelector('a[aria-current="true"]')?.textContent).toBe("Alpha Co");
  });

  it("the screen-reader prefix is 'View: ' for the group and 'Company: ' for a company", () => {
    expect(sw({ group: { ...GROUP, current: true }, currentLaneId: "" }).container.querySelector("summary .sr-only")?.textContent).toBe("View: ");
    expect(sw().container.querySelector("summary .sr-only")?.textContent).toBe("Company: ");
  });

  it("on a group page the summary is the group's name and only the group is current", () => {
    const { container } = sw({ currentLaneId: "", group: { ...GROUP, current: true } });
    expect(container.querySelector("summary")?.textContent).toBe("View: Sample Group");
    expect(container.querySelectorAll("[aria-current]")).toHaveLength(1);
    expect(container.querySelector('a[aria-current="true"]')?.textContent).toBe("Sample Group");
    expect(hrefs(container)).toEqual(["/group", "/AA", "/BB"]); // T-387: every item opens a Home
  });

  it("T-387: from any page of a company the list opens the group's Home and each company's Home (the page is not kept)", () => {
    for (const pathname of ["/AA/contacts", "/AA/finance", "/AA/inbox/some-id", "/AA"]) {
      const { container, unmount } = render(
        <AppShell brand={BRAND} lanes={TWO} scope={{ kind: "lane", laneId: "AA" }} group={{ name: "Sample Group", href: "/group" }} pathname={pathname} signOut={noop}>
          <h1>Content</h1>
        </AppShell>,
      );
      for (const ul of container.querySelectorAll('[data-slot="lane-switcher"] ul')) expect([...ul.querySelectorAll("a")].map((a) => a.getAttribute("href")), pathname).toEqual(["/group", "/AA", "/BB"]);
      unmount();
    }
  });

  it("T-387: from any page of the group the list opens each company's Home", () => {
    const { container } = render(
      <AppShell brand={BRAND} lanes={TWO} scope={groupScope("Sample Group")} pathname="/group/finance" signOut={noop}>
        <h1>Content</h1>
      </AppShell>,
    );
    for (const ul of container.querySelectorAll('[data-slot="lane-switcher"] ul')) expect([...ul.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/group", "/AA", "/BB"]);
  });

  it("T-387: a company shell with pending entries draws them as placeholders, never as links; Home and Settings stay links", () => {
    const { container } = render(
      <AppShell brand={BRAND} lanes={TWO} scope={{ kind: "lane", laneId: "BB" }} pendingKeys={["finance", "inbox", "messages", "calendar", "projects", "home", "settings"]} pathname="/BB" signOut={noop}>
        <h1>Content</h1>
      </AppShell>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    const labels = within(nav).getAllByRole("link").map((l) => l.textContent);
    expect(labels).toContain("Home");
    expect(labels).toContain("Settings");
    for (const gone of ["Finance", "Mail", "Teams", "Calendar", "Tasks"]) expect(labels, gone).not.toContain(gone);
    expect(nav.querySelectorAll('[data-slot="nav-placeholder"]').length).toBe(5);
    for (const s of container.querySelectorAll('[data-slot="lane-switcher"] summary')) expect(s.textContent).toBe("Company: Beta Co");
  });

  it("is always the disclosure when the group is offered, and keeps T-304's data-menu marker", () => {
    const { container } = sw({ lanes: ONE });
    expect(container.querySelector("details[data-menu]")).not.toBeNull();
  });

  it("without the group item it is exactly as before (one company: a static label, no list)", () => {
    const { container } = render(<LaneSwitcher lanes={ONE} currentLaneId="AA" />);
    expect(container.querySelector("details")).toBeNull();
    expect(container.textContent).toBe("Company: Alpha Co");
  });

  it("the separator under the group is decorative: not a link, not a list item of its own", () => {
    const { container } = sw();
    expect(container.querySelectorAll("li")).toHaveLength(3);
    expect(container.querySelector('[role="separator"]')).toBeNull();
  });
});

describe("AppShell, group scope", () => {
  const groupShell = (over: Partial<Parameters<typeof AppShell>[0]> = {}) =>
    render(
      <AppShell brand={BRAND} lanes={TWO} scope={GROUP_SCOPE} pathname="/group" signOut={noop} firstName="Sam" now={new Date("2026-11-30T15:00:00Z")} {...over}>
        <h1>Content</h1>
      </AppShell>,
    );

  it("side menu: only the group's pages (Home, ONE Messages entry (T-401), Calendar, Finance, Tasks, Contacts), linked under /group, plus the note about the company-only pages (test 21)", () => {
    const { container } = groupShell();
    const nav = screen.getByRole("navigation", { name: "Main" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Home", "Messages", "Calendar", "Finance", "Tasks", "Contacts"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/group", "/group/messages", "/group/calendar", "/group/finance", "/group/projects", "/group/contacts"]);
    expect(nav.querySelector("details[data-slot=nav-group]")).toBeNull(); // no Mail / Teams / Messages sub-entries
    expect(links[0]?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('[data-slot="group-menu-note"]')?.textContent).toBe("Settings, approvals and the assistant are in each company.");
    for (const absent of ["Claude", "ChatGPT", "Settings"]) expect(within(nav).queryByRole("link", { name: absent })).toBeNull();
  });

  it("selects Contacts on /group/contacts", () => {
    groupShell({ pathname: "/group/contacts" });
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link").filter((l) => l.hasAttribute("aria-current")).map((l) => l.textContent)).toEqual(["Contacts"]);
  });

  it("iPhone tabs: Home, Messages, Calendar and More; Messages is selected on /group/inbox, /group/messages and /group/texts; More on /group/more, /group/finance and /group/contacts", () => {
    for (const [path, selected] of [["/group", "Home"], ["/group/inbox", "Messages"], ["/group/messages", "Messages"], ["/group/texts", "Messages"], ["/group/calendar", "Calendar"], ["/group/more", "More"], ["/group/finance", "More"], ["/group/contacts", "More"]] as const) {
      const { unmount } = groupShell({ pathname: path });
      const tabs = screen.getByRole("navigation", { name: "Tabs" });
      expect(within(tabs).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Messages", "Calendar", "More"]);
      expect(within(tabs).getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/group", "/group/messages", "/group/calendar", "/group/more"]);
      expect(within(tabs).getAllByRole("link").filter((l) => l.hasAttribute("aria-current")).map((l) => l.textContent)).toEqual([selected]);
      unmount();
    }
  });

  it("the switcher shows the group name on both the side menu and the phone band, and switching to a company opens its Home (T-387)", () => {
    const { container } = groupShell({ pathname: "/group/contacts" });
    for (const s of container.querySelectorAll('[data-slot="lane-switcher"] summary')) expect(s.textContent).toBe("View: Sample Group");
    expect(hrefs(container)).toEqual(expect.arrayContaining(["/AA", "/BB"]));
    expect(hrefs(container)).not.toContain("/AA/contacts");
    expect(hrefs(container)).not.toContain("/BB/contacts");
    const home = groupShell({ pathname: "/group" });
    expect(hrefs(home.container)).toEqual(expect.arrayContaining(["/AA", "/BB"]));
  });

  it("the phone title is the Home greeting on /group and More on /group/more; no company is current in the list", () => {
    const { container } = groupShell();
    expect(container.querySelector('[data-slot="mobile-title"]')?.textContent).toContain("Sam");
    expect(container.querySelectorAll('[data-slot="lane-switcher"] a[aria-current="true"]')).toHaveLength(2); // the group item, once per switcher (side menu, phone band)
    expect(container.querySelectorAll('[data-slot="lane-switcher"] a[aria-current="true"][href="/group"]')).toHaveLength(2);
  });

  it("T-401: the one Messages entry is selected on /group/inbox, /group/messages and /group/texts, and on nothing else; the phone has no switch between pages", () => {
    for (const path of ["/group/inbox", "/group/inbox/AA/abc", "/group/messages", "/group/texts"]) {
      const { unmount } = groupShell({ pathname: path });
      const nav = screen.getByRole("navigation", { name: "Main" });
      expect(within(nav).getAllByRole("link").filter((l) => l.hasAttribute("aria-current")).map((l) => l.textContent), path).toEqual(["Messages"]);
      expect(screen.getByRole("main").querySelector("[data-slot=group-switch]")).toBeNull();
      unmount();
    }
    for (const path of ["/group", "/group/calendar", "/group/finance"]) {
      const { unmount } = groupShell({ pathname: path });
      expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").filter((l) => l.textContent === "Messages" && l.hasAttribute("aria-current"))).toHaveLength(0);
      unmount();
    }
  });

  it("T-401: no Teams entry and no Teams dot in the group menu; the phone title of the three message pages is Messages", () => {
    for (const path of ["/group/inbox", "/group/messages", "/group/texts"]) {
      const { container: c, unmount } = groupShell({ pathname: path });
      expect(within(screen.getByRole("navigation", { name: "Main" })).queryByRole("link", { name: "Teams" })).toBeNull();
      expect(c.querySelector('[data-slot="mobile-title"]')?.textContent).toBe("Messages");
      unmount();
    }
  });
});

describe("AppShell, group scope with the optional pages arriving later (T-325)", () => {
  const late = (promise: Promise<readonly NavKey[]>) =>
    act(async () => {
      render(
      <AppShell brand={BRAND} lanes={TWO} scope={groupScope("Sample Group", GROUP_FIXED_PAGES)} latePages={promise} pathname="/group" signOut={noop}>
        <h1>Content</h1>
      </AppShell>,
      );
    });
  const names = (label: string) => within(screen.getByRole("navigation", { name: label })).getAllByRole("link").map((l) => l.textContent);

  it("draws the shell, the page and the fixed entries at once; the optional entries join, in menu order, when the list arrives", async () => {
    let release: (pages: readonly NavKey[]) => void = () => undefined;
    await late(new Promise((resolve) => (release = resolve)));
    expect(screen.getByRole("heading", { name: "Content" })).toBeTruthy();
    expect(names("Main")).toEqual(["Home", "Messages", "Contacts"]); // the fixed pages (T-401: Messages is one of them)
    expect(names("Tabs")).toEqual(["Home", "Messages", "More"]);
    await act(async () => release(["inbox", "finance"]));
    expect((await screen.findAllByRole("link", { name: "Finance" })).length).toBe(1);
    expect(names("Main")).toEqual(["Home", "Messages", "Finance", "Contacts"]); // Mail is not a menu entry any more, whatever the list says
    expect(names("Tabs")).toEqual(["Home", "Messages", "More"]);
    expect(screen.getByRole("heading", { name: "Content" })).toBeTruthy();
  });

  // M1: every optional entry has its slot in its FINAL place from the first paint (an aria-hidden placeholder, never a link), so nothing moves when the list arrives.
  const slots = (label: string) => {
    const nav = screen.getByRole("navigation", { name: label });
    // (the Messages group is a disclosure: its entries are listed in place of it, in order)
    const one = (c: Element): string[] => (c.getAttribute("aria-hidden") === "true" ? ["placeholder"] : c.tagName === "A" ? [c.textContent ?? ""] : c.tagName === "DETAILS" ? [...c.querySelectorAll("li > *")].flatMap(one) : ["?"]);
    return [...nav.children].flatMap(one);
  };
  it("the fallback and the settled state have the same number of menu rows and tab slots, in the same order, when every module is shown; placeholders are aria-hidden and not links", async () => {
    let release: (pages: readonly NavKey[]) => void = () => undefined;
    await late(new Promise((resolve) => (release = resolve)));
    const menuBefore = slots("Main");
    const tabsBefore = slots("Tabs");
    expect(menuBefore).toEqual(["Home", "Messages", "placeholder", "placeholder", "placeholder", "Contacts"]);
    expect(tabsBefore).toEqual(["Home", "Messages", "placeholder", "More"]);
    for (const label of ["Main", "Tabs"]) for (const c of screen.getByRole("navigation", { name: label }).querySelectorAll('[aria-hidden="true"]')) if (c.tagName !== "svg" && c.closest("svg") === null) {
      expect(c.tagName).not.toBe("A");
      expect(c.querySelector("a, button, [tabindex]")).toBeNull();
      expect(c.textContent).toBe("");
    }
    await act(async () => release(["inbox", "calendar", "finance", "projects", "messages"]));
    await screen.findAllByRole("link", { name: "Finance" });
    expect(slots("Main")).toHaveLength(menuBefore.length);
    expect(slots("Tabs")).toHaveLength(tabsBefore.length);
    expect(slots("Main")).toEqual(["Home", "Messages", "Calendar", "Finance", "Tasks", "Contacts"]);
    expect(slots("Tabs")).toEqual(["Home", "Messages", "Calendar", "More"]);
    expect([...screen.getByRole("navigation", { name: "Main" }).querySelectorAll('[aria-hidden="true"]')].filter((e) => e.tagName.toLowerCase() !== "svg")).toEqual([]);
  });

  it("a module no company shows loses its slot after settling (the only jump); the fixed entries stay where they were", async () => {
    await late(Promise.resolve(["finance"]));
    await screen.findAllByRole("link", { name: "Finance" });
    expect(slots("Main")).toEqual(["Home", "Messages", "Finance", "Contacts"]);
    expect(slots("Tabs")).toEqual(["Home", "Messages", "More"]);
  });

  it("the placeholder of the page being drawn is neutral: nothing is marked current until the list says the entry exists", async () => {
    await act(async () => {
      render(
        <AppShell brand={BRAND} lanes={TWO} scope={groupScope("Sample Group", GROUP_FIXED_PAGES)} latePages={new Promise(() => undefined)} pathname="/group/calendar" signOut={noop}>
          <h1>Content</h1>
        </AppShell>,
      );
    });
    expect(document.querySelectorAll('nav[aria-label="Main"] [aria-current]')).toHaveLength(0); // Calendar is still a placeholder
    expect(document.querySelectorAll('nav[aria-label="Tabs"] [aria-current]')).toHaveLength(0);
  });

  it("T-401: the Messages tab and entry always open /group/messages, before and after the list arrives; placeholders are not links", async () => {
    let release: (pages: readonly NavKey[]) => void = () => undefined;
    await late(new Promise((resolve) => (release = resolve)));
    const tabHref = () => within(screen.getByRole("navigation", { name: "Tabs" })).getByRole("link", { name: "Messages" }).getAttribute("href");
    expect(tabHref()).toBe("/group/messages");
    for (const l of within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link")) expect(["/group", "/group/messages", "/group/contacts"]).toContain(l.getAttribute("href"));
    await act(async () => release(["inbox", "messages", "calendar"]));
    await screen.findAllByRole("link", { name: "Calendar" });
    expect(tabHref()).toBe("/group/messages");
  });

  it("an empty settled list leaves exactly the fixed entries (an entry appears only when a company shows its module)", async () => {
    await late(Promise.resolve([]));
    expect(names("Main")).toEqual(["Home", "Messages", "Contacts"]); // Messages (the placeholder) is a fixed page of the group (D-109 (a))
  });
});

describe("AppShell, company scope with the group offered", () => {
  it("adds only the group item to the list; the menu and tabs are the company's", () => {
    const { container } = render(
      <AppShell brand={BRAND} lanes={TWO} scope={{ kind: "lane", laneId: "AA" }} group={{ name: "Sample Group", href: "/group" }} pathname="/AA/contacts" signOut={noop}>
        <h1>Content</h1>
      </AppShell>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Mail", "Teams", "Messages", "Calendar", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Settings"]);
    expect(container.querySelector('[data-slot="group-menu-note"]')).toBeNull();
    for (const s of container.querySelectorAll('[data-slot="lane-switcher"] summary')) expect(s.textContent).toBe("Company: Alpha Co");
    expect(container.querySelectorAll('[data-slot="lane-switcher"] ul li a')[0]?.getAttribute("href")).toBe("/group");
  });
});
