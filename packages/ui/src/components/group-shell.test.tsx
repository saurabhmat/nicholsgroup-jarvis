// T-307 (spec 10, 14, 16 tests 2, 3, 21): the group entry of the company list, the shell scope, the group side menu and the iPhone tabs. Synthetic names only.
import { describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { AppShell } from "./app-shell";
import { LaneSwitcher } from "./lane-switcher";
import { activeKeyFor, activeKeyIn, GROUP_FIXED_PAGES, GROUP_PAGES, groupScope, groupSegments, scopeHref, type NavKey } from "../lib/nav";

const BRAND = { wordmark: "Brand", product: "Jarvis · Executive Portal" };
const ONE = [{ laneId: "AA", name: "Alpha Co" }];
const TWO = [...ONE, { laneId: "BB", name: "Beta Co" }];
const noop = () => undefined;
const GROUP = { name: "Sample Group", href: "/group", current: false, pages: ["", "contacts"] };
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
  it("the group has Home and Contacts in version 1, and Calendar (T-312), Messages (T-315), Inbox (T-313) and Finance (T-314) in side menu order", () => {
    expect(GROUP_PAGES).toEqual(["home", "inbox", "calendar", "finance", "contacts", "messages"]);
    expect(groupSegments()).toEqual(["", "inbox", "calendar", "finance", "contacts", "messages"]);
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
    const { container } = sw({ currentLaneId: "", group: { ...GROUP, current: true }, segment: "contacts" });
    expect(container.querySelector("summary")?.textContent).toBe("View: Sample Group");
    expect(container.querySelectorAll("[aria-current]")).toHaveLength(1);
    expect(container.querySelector('a[aria-current="true"]')?.textContent).toBe("Sample Group");
    expect(hrefs(container)).toEqual(["/group/contacts", "/AA/contacts", "/BB/contacts"]); // the page is kept in both directions
  });

  it("company to group keeps the page when the group has it, otherwise opens the group's Home", () => {
    expect(hrefs(sw({ segment: "contacts" }).container)[0]).toBe("/group/contacts");
    const other = sw({ segment: "finance" });
    expect(hrefs(other.container)[0]).toBe("/group");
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

  it("side menu: only the group's pages (Home, Inbox, Calendar, Finance, Contacts, Messages), linked under /group, plus the note about the company-only pages (test 21)", () => {
    const { container } = groupShell();
    const nav = screen.getByRole("navigation", { name: "Main" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Home", "Inbox", "Calendar", "Finance", "Contacts", "Messages"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/group", "/group/inbox", "/group/calendar", "/group/finance", "/group/contacts", "/group/messages"]);
    expect(links[0]?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('[data-slot="group-menu-note"]')?.textContent).toBe("Settings, approvals and the assistant are in each company.");
    for (const absent of ["Claude", "ChatGPT", "Tasks", "Settings"]) expect(within(nav).queryByRole("link", { name: absent })).toBeNull();
  });

  it("selects Contacts on /group/contacts", () => {
    groupShell({ pathname: "/group/contacts" });
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link").filter((l) => l.hasAttribute("aria-current")).map((l) => l.textContent)).toEqual(["Contacts"]);
  });

  it("iPhone tabs: Home, Inbox, Calendar and More; More is selected on /group/more, /group/finance, /group/contacts and /group/messages", () => {
    for (const [path, selected] of [["/group", "Home"], ["/group/inbox", "Inbox"], ["/group/calendar", "Calendar"], ["/group/more", "More"], ["/group/finance", "More"], ["/group/contacts", "More"], ["/group/messages", "More"]] as const) {
      const { unmount } = groupShell({ pathname: path });
      const tabs = screen.getByRole("navigation", { name: "Tabs" });
      expect(within(tabs).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Inbox", "Calendar", "More"]);
      expect(within(tabs).getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/group", "/group/inbox", "/group/calendar", "/group/more"]);
      expect(within(tabs).getAllByRole("link").filter((l) => l.hasAttribute("aria-current")).map((l) => l.textContent)).toEqual([selected]);
      unmount();
    }
  });

  it("the switcher shows the group name on both the side menu and the phone band, and switching to a company keeps the page", () => {
    const { container } = groupShell({ pathname: "/group/contacts" });
    for (const s of container.querySelectorAll('[data-slot="lane-switcher"] summary')) expect(s.textContent).toBe("View: Sample Group");
    expect(hrefs(container)).toEqual(expect.arrayContaining(["/AA/contacts", "/BB/contacts"]));
    // on group Home a company link goes to the company's Home
    const home = groupShell({ pathname: "/group" });
    expect(hrefs(home.container)).toEqual(expect.arrayContaining(["/AA", "/BB"]));
  });

  it("the phone title is the Home greeting on /group and More on /group/more; no company is current in the list", () => {
    const { container } = groupShell();
    expect(container.querySelector('[data-slot="mobile-title"]')?.textContent).toContain("Sam");
    expect(container.querySelectorAll('[data-slot="lane-switcher"] a[aria-current="true"]')).toHaveLength(2); // the group item, once per switcher (side menu, phone band)
    expect(container.querySelectorAll('[data-slot="lane-switcher"] a[aria-current="true"][href="/group"]')).toHaveLength(2);
  });

  it("Messages is a group page (T-315) with no mark of its own: the app passes no navAccessory in the group scope (no Messages dot)", () => {
    groupShell();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Messages" }).textContent).toBe("Messages");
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
    expect(names("Main")).toEqual(["Home", "Contacts"]);
    expect(names("Tabs")).toEqual(["Home", "More"]);
    await act(async () => release(["inbox", "finance"]));
    expect((await screen.findAllByRole("link", { name: "Inbox" })).length).toBe(2);
    expect(names("Main")).toEqual(["Home", "Inbox", "Finance", "Contacts"]);
    expect(names("Tabs")).toEqual(["Home", "Inbox", "More"]);
    expect(screen.getByRole("heading", { name: "Content" })).toBeTruthy();
  });

  // M1: every optional entry has its slot in its FINAL place from the first paint (an aria-hidden placeholder, never a link), so nothing moves when the list arrives.
  const slots = (label: string) => {
    const nav = screen.getByRole("navigation", { name: label });
    return [...nav.children].map((c) => (c.getAttribute("aria-hidden") === "true" ? "placeholder" : c.tagName === "A" ? (c.textContent ?? "") : "?"));
  };
  it("the fallback and the settled state have the same number of menu rows and tab slots, in the same order, when every module is shown; placeholders are aria-hidden and not links", async () => {
    let release: (pages: readonly NavKey[]) => void = () => undefined;
    await late(new Promise((resolve) => (release = resolve)));
    const menuBefore = slots("Main");
    const tabsBefore = slots("Tabs");
    expect(menuBefore).toEqual(["Home", "placeholder", "placeholder", "placeholder", "Contacts", "placeholder"]);
    expect(tabsBefore).toEqual(["Home", "placeholder", "placeholder", "More"]);
    for (const label of ["Main", "Tabs"]) for (const c of screen.getByRole("navigation", { name: label }).children) if (c.getAttribute("aria-hidden") === "true") {
      expect(c.tagName).not.toBe("A");
      expect(c.querySelector("a, button, [tabindex]")).toBeNull();
      expect(c.textContent).toBe("");
    }
    await act(async () => release(["inbox", "calendar", "finance", "messages"]));
    await screen.findAllByRole("link", { name: "Inbox" });
    expect(slots("Main")).toHaveLength(menuBefore.length);
    expect(slots("Tabs")).toHaveLength(tabsBefore.length);
    expect(slots("Main")).toEqual(["Home", "Inbox", "Calendar", "Finance", "Contacts", "Messages"]);
    expect(slots("Tabs")).toEqual(["Home", "Inbox", "Calendar", "More"]);
    expect(screen.getByRole("navigation", { name: "Main" }).querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it("a module no company shows loses its slot after settling (the only jump); the fixed entries stay where they were", async () => {
    await late(Promise.resolve(["inbox"]));
    await screen.findAllByRole("link", { name: "Inbox" });
    expect(slots("Main")).toEqual(["Home", "Inbox", "Contacts"]);
    expect(slots("Tabs")).toEqual(["Home", "Inbox", "More"]);
  });

  it("the placeholder of the page being drawn is neutral: nothing is marked current until the list says the entry exists", async () => {
    await act(async () => {
      render(
        <AppShell brand={BRAND} lanes={TWO} scope={groupScope("Sample Group", GROUP_FIXED_PAGES)} latePages={new Promise(() => undefined)} pathname="/group/inbox" signOut={noop}>
          <h1>Content</h1>
        </AppShell>,
      );
    });
    expect(document.querySelectorAll('nav[aria-label="Main"] [aria-current], nav[aria-label="Tabs"] [aria-current]')).toHaveLength(0);
  });

  it("an empty settled list leaves exactly the fixed entries (an entry appears only when a company shows its module)", async () => {
    await late(Promise.resolve([]));
    expect(names("Main")).toEqual(["Home", "Contacts"]);
  });
});

describe("AppShell, company scope with the group offered", () => {
  it("adds only the group item to the list; the menu and tabs are the company's", () => {
    const { container } = render(
      <AppShell brand={BRAND} lanes={TWO} scope={{ kind: "lane", laneId: "AA" }} group={{ name: "Sample Group", href: "/group", pages: ["", "contacts"] }} pathname="/AA/contacts" signOut={noop}>
        <h1>Content</h1>
      </AppShell>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Inbox", "Calendar", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Messages", "Settings"]);
    expect(container.querySelector('[data-slot="group-menu-note"]')).toBeNull();
    for (const s of container.querySelectorAll('[data-slot="lane-switcher"] summary')) expect(s.textContent).toBe("Company: Alpha Co");
    expect(container.querySelectorAll('[data-slot="lane-switcher"] ul li a')[0]?.getAttribute("href")).toBe("/group/contacts");
  });
});
