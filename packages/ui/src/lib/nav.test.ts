import { describe, expect, it } from "vitest";
import { activeKey, activeKeyIn, coveredByTab, GROUP_FIXED_PAGES, GROUP_MENU_PAGES, GROUP_PAGES, GROUP_SIDE_MENU, groupMenuKey, groupPagePaths, groupPathAllowed, greetingFor, homeHeading, laneHref, MENU_GROUPS, menuEntries, menuGroupOf, menuKeyFor, pageHeading, MOBILE_TABS, MORE_ITEMS, NAV_ITEMS, navItem, SETTINGS_PAGES, SIDE_MENU, type NavKey } from "./nav";

describe("navigation data", () => {
  it("T-346: the side menu order is Home, Mail, Teams, Messages, Calendar, Claude, ChatGPT, Finance, Tasks, Contacts, Settings, with no hidden modules", () => {
    expect(SIDE_MENU.map((k) => navItem(k).label)).toEqual(["Home", "Mail", "Teams", "Messages", "Calendar", "Claude", "ChatGPT", "Finance", "Tasks", "Contacts", "Settings"]);
    expect(new Set(SIDE_MENU).size).toBe(SIDE_MENU.length);
    const text = JSON.stringify(NAV_ITEMS).toLowerCase();
    for (const hidden of ["search", "commitment", "all companies"]) expect(text).not.toContain(hidden);
  });

  it("T-271: Get started, Approvals and Assistant keep their pages, sit under Settings, and are not in the side menu", () => {
    expect([...SETTINGS_PAGES]).toEqual(["onboarding", "approvals", "assistant"]);
    for (const key of SETTINGS_PAGES) {
      expect(SIDE_MENU).not.toContain(key);
      expect(navItem(key).segment).toBe(key);
      expect(activeKey("PKG", `/PKG/${key}`)).toBe(key);
      expect(menuKeyFor(key)).toBe("settings");
    }
    expect(menuKeyFor("finance")).toBe("finance");
    expect(menuKeyFor("more")).toBe("more");
    expect(menuKeyFor(null)).toBeNull();
    // every page is either a menu entry or reached from Settings, never both and never neither
    expect([...SIDE_MENU, ...SETTINGS_PAGES].sort()).toEqual(NAV_ITEMS.map((i) => i.key).sort());
  });

  it("T-271: Tasks is the Projects page renamed (same URL), and the new pages have their own segments", () => {
    expect(navItem("projects")).toMatchObject({ label: "Tasks", segment: "projects", heading: { lead: "Tasks" } });
    for (const key of ["claude", "chatgpt", "contacts", "messages", "texts"] as const) {
      expect(navItem(key).segment).toBe(key);
      expect(activeKey("PKG", `/PKG/${key}`)).toBe(key);
    }
  });

  it("T-346: labels, headings and placeholders of the three pages under Messages; the addresses of the first two do not change", () => {
    expect(["inbox", "messages", "texts"].map((k) => navItem(k as NavKey))).toEqual([
      { key: "inbox", label: "Mail", segment: "inbox", placeholder: { title: "Mail is not set up yet", description: "Mail appears here once a mailbox is connected." }, heading: { lead: "Mail" } },
      { key: "messages", label: "Teams", segment: "messages", placeholder: { title: "Teams is not set up yet", description: "Microsoft Teams chats appear here once Teams is connected." }, heading: { lead: "Teams" } },
      { key: "texts", label: "Messages", segment: "texts", placeholder: { title: "Messages are not set up yet", description: "Messages from a phone number, such as WhatsApp, will appear here once one is connected." }, heading: { lead: "Messages" } },
    ]);
  });

  it("T-346: the menu group and its entries (a group with no shown child disappears; a group keeps its shown children; one shown child keeps the parent)", () => {
    expect(MENU_GROUPS).toEqual([{ id: "conversations", label: "Messages", children: ["inbox", "messages", "texts"] }]);
    expect(menuGroupOf("inbox")?.id).toBe("conversations");
    expect(menuGroupOf("texts")?.id).toBe("conversations");
    expect(menuGroupOf("calendar")).toBeNull();
    expect(menuGroupOf("more")).toBeNull();
    expect(menuGroupOf(null)).toBeNull();
    const all = menuEntries(() => true);
    expect(all.map((e) => (e.kind === "item" ? e.key : `${e.group.label}[${e.children.join(",")}]`))).toEqual(["home", "Messages[inbox,messages,texts]", "calendar", "claude", "chatgpt", "finance", "projects", "contacts", "settings"]);
    const without = (...hidden: NavKey[]) => menuEntries((k) => !hidden.includes(k)).find((e) => e.kind === "group");
    expect(without("messages")).toMatchObject({ children: ["inbox", "texts"] });
    expect(without("inbox", "messages")).toMatchObject({ children: ["texts"] }); // D-109 (a): the parent stays with Messages only
    expect(without("inbox", "messages", "texts")).toBeUndefined();
    // a group's place is the place of its first child in the given order
    expect(menuEntries(() => true, ["calendar", "texts", "home", "inbox"]).map((e) => (e.kind === "item" ? e.key : e.group.id))).toEqual(["calendar", "conversations", "home"]);
    expect(menuEntries(() => true, ["calendar", "texts", "home", "inbox"])[1]).toMatchObject({ children: ["inbox", "texts"] });
  });

  it("T-346: the iPhone tabs are Home, Messages, Calendar, Claude and More; the Messages tab covers Mail, Teams and Messages and opens Mail", () => {
    expect(MOBILE_TABS.map((t) => t.label)).toEqual(["Home", "Messages", "Calendar", "Claude", "More"]);
    expect(MOBILE_TABS.find((t) => t.group === "conversations")).toEqual({ key: "inbox", label: "Messages", segment: "inbox", icon: "mail", covers: ["inbox", "messages", "texts"], group: "conversations" });
    expect(MOBILE_TABS.filter((t) => t.group).length).toBe(1);
    expect([...MORE_ITEMS]).toEqual(["chatgpt", "finance", "projects", "contacts", "settings"]);
    expect(MORE_ITEMS).not.toContain("messages");
    // the tabs, then More, cover every side menu entry exactly once
    const covers = MOBILE_TABS.flatMap((t) => t.covers).filter((k) => !SETTINGS_PAGES.includes(k));
    expect([...covers].sort()).toEqual([...SIDE_MENU].sort());
    expect(new Set(covers).size).toBe(covers.length);
    const covered = new Set(MOBILE_TABS.flatMap((t) => t.covers));
    for (const item of NAV_ITEMS) expect(covered.has(item.key)).toBe(true);
    expect(coveredByTab("messages")).toBe(true);
    expect(coveredByTab("texts")).toBe(true);
    expect(coveredByTab("inbox")).toBe(true);
    expect(coveredByTab("finance")).toBe(false); // More lists it
    expect(MOBILE_TABS.find((t) => t.key === "more")?.covers).toEqual([...MORE_ITEMS, ...SETTINGS_PAGES]);
    expect(MOBILE_TABS.map((t) => t.key)).not.toContain("onboarding");
    expect(navItem("onboarding").heading).toEqual({ lead: "Set up your", accent: "brain" });
  });

  it("has no company names (rule 2)", () => {
    expect(JSON.stringify([NAV_ITEMS, MOBILE_TABS]).toLowerCase()).not.toMatch(/pub k|pkg|nichols/);
  });

  it("builds lane URLs and finds the active module", () => {
    expect(laneHref("PKG")).toBe("/PKG");
    expect(laneHref("PKG", "finance")).toBe("/PKG/finance");
    expect(activeKey("PKG", "/PKG")).toBe("home");
    expect(activeKey("PKG", "/PKG/finance/detail")).toBe("finance");
    expect(activeKey("PKG", "/PKG/more")).toBe("more");
    expect(activeKey("PKG", "/PKG/unknown")).toBeNull();
    expect(activeKey("PKG", "/PKGX/finance")).toBeNull();
    expect(activeKey("PKG", "/APK/finance")).toBeNull();
    expect(navItem("approvals").segment).toBe("approvals");
  });
});

describe("headings and the More tab", () => {
  it("the More tab covers the More rows first (single source), then the pages under Settings", () => {
    expect(MOBILE_TABS.find((t) => t.key === "more")?.covers.slice(0, MORE_ITEMS.length)).toEqual([...MORE_ITEMS]);
  });

  it("has the prototype headings with accents", () => {
    expect(navItem("finance").heading).toEqual({ lead: "Finance", accent: "at a glance" });
    expect(navItem("approvals").heading).toEqual({ lead: "Approvals", accent: "waiting for you" });
    expect(navItem("inbox").heading).toEqual({ lead: "Mail" });
  });

  const MORNING = new Date("2026-11-11T14:00:00Z"); // 9:00 AM Eastern
  it("builds the Home title with or without a name", () => {
    expect(homeHeading("Robert", MORNING)).toEqual({ lead: "Good morning,", accent: "Robert" });
    expect(homeHeading(undefined, MORNING)).toEqual({ lead: "Good morning" });
    expect(homeHeading("  ", MORNING)).toEqual({ lead: "Good morning" });
    expect(pageHeading("more")).toEqual({ lead: "More" });
    expect(pageHeading("home", "Robert", MORNING).accent).toBe("Robert");
    expect(pageHeading("home", "Robert", new Date("2026-11-11T22:00:00Z")).lead).toBe("Good evening,");
  });

  // T-240: by America/New_York time of day, whatever the viewer's zone.
  it("greets by Eastern time: morning before 12:00, afternoon 12:00-16:59, evening from 17:00", () => {
    const at = (iso: string) => greetingFor(new Date(iso));
    // November: EST (UTC-5)
    expect(at("2026-11-11T04:59:00Z")).toBe("Good evening"); // 11:59 PM the day before
    expect(at("2026-11-11T05:00:00Z")).toBe("Good morning"); // 12:00 AM
    expect(at("2026-11-11T16:59:00Z")).toBe("Good morning"); // 11:59 AM
    expect(at("2026-11-11T17:00:00Z")).toBe("Good afternoon"); // 12:00 PM
    expect(at("2026-11-11T21:59:00Z")).toBe("Good afternoon"); // 4:59 PM
    expect(at("2026-11-11T22:00:00Z")).toBe("Good evening"); // 5:00 PM
    expect(at("2026-11-12T04:59:00Z")).toBe("Good evening"); // 11:59 PM
  });
  it("follows daylight time: the same UTC instants fall an hour earlier in July (EDT, UTC-4)", () => {
    const at = (iso: string) => greetingFor(new Date(iso));
    expect(at("2026-07-01T15:59:00Z")).toBe("Good morning"); // 11:59 AM EDT
    expect(at("2026-07-01T16:00:00Z")).toBe("Good afternoon"); // 12:00 PM EDT
    expect(at("2026-07-01T20:59:00Z")).toBe("Good afternoon"); // 4:59 PM EDT
    expect(at("2026-07-01T21:00:00Z")).toBe("Good evening"); // 5:00 PM EDT
  });
  it("the DST changeover days: spring forward (Mar 8 2026) and fall back (Nov 1 2026)", () => {
    const at = (iso: string) => greetingFor(new Date(iso));
    expect(at("2026-03-08T15:59:00Z")).toBe("Good morning"); // 11:59 AM EDT (the zone switched at 2 AM)
    expect(at("2026-03-08T16:00:00Z")).toBe("Good afternoon");
    expect(at("2026-11-01T16:59:00Z")).toBe("Good morning"); // 11:59 AM EST (fell back at 2 AM)
    expect(at("2026-11-01T17:00:00Z")).toBe("Good afternoon");
  });
  it("never depends on the process zone", () => {
    const old = process.env.TZ;
    try {
      for (const tz of ["Asia/Tokyo", "America/Los_Angeles", "UTC"]) {
        process.env.TZ = tz;
        expect(greetingFor(new Date("2026-11-11T14:00:00Z"))).toBe("Good morning");
        expect(greetingFor(new Date("2026-11-11T23:00:00Z"))).toBe("Good evening");
      }
    } finally {
      if (old === undefined) delete process.env.TZ;
      else process.env.TZ = old;
    }
  });

  it("gives every tab an icon", () => {
    expect(MOBILE_TABS.map((t) => t.icon)).toEqual(["home", "mail", "calendar", "chat", "more"]);
  });
});

describe("groupPathAllowed: the open mail of the group Mail pane (T-373)", () => {
  it("allows exactly /group/inbox/<CODE>/<id>", () => {
    for (const p of ["/group/inbox/AA/abc123", "/group/inbox/NCAP/18f3a2b4c5d6e7f8", "/group/inbox/AA/AAMkAGI2%3D%3D", "/group/inbox/AA/a-b_c.d+e:f@g=h", "/group/inbox/AA/x/"]) expect(groupPathAllowed(p), p).toBe(true);
  });
  it("refuses everything else that is deeper", () => {
    for (const p of [
      "/group/inbox/AA/abc/extra",
      "/group/inbox/aa/abc",
      "/group/inbox/ABCDEFGHI/abc",
      "/group/inbox/A1/abc",
      "/group/inbox//abc",
      "/group/inbox/AA/",
      "/group/inbox/AA",
      "/group/inbox/AA//",
      "/group/inbox/AA/a%2Fb",
      "/group/inbox/AA/a%2fb",
      "/group/inbox/AA/a%5Cb",
      "/group/inbox/AA/a%5cb",
      "/group/inbox/AA/..",
      "/group/inbox/AA/.",
      "/group/inbox/AA/%2e%2e",
      "/group/inbox/AA/a\\b",
      "/group/inbox/AA/a%00b",
      "/group/inbox/AA/a b",
      "/group/inbox/AA/a%",
      `/group/inbox/AA/${"a".repeat(1537)}`,
      "/group/texts/AA/abc",
      "/group/finance/AA/abc",
      "/group/contacts/AA/abc",
      "/group/more/AA/abc",
      "/group/calendar/AA/abc",
      "/group/Inbox/AA/abc",
    ]) expect(groupPathAllowed(p), p).toBe(false);
  });
});

describe("groupPathAllowed (the proxy's list for /group, from GROUP_PAGES plus More)", () => {
  it("allows the group's own paths only", () => {
    for (const p of ["/group", "/group/", "/group/more", "/group/more/", "/group/contacts", "/group/calendar", "/group/messages", "/group/calendar/", "/group/inbox", "/group/finance", "/group/texts", "/group/texts/"]) expect(groupPathAllowed(p), p).toBe(true);
    for (const p of ["/group/finance/x", "/group/inbox/x", "/group/finance/receivables", "/group/settings", "/group/onboarding", "/group/contacts/x", "/group/more/x", "/group//", "/groupx", "/PKG", "/group/%63ontacts", "/group/calendar/x", "/group/messages/x", "/group/texts/x"]) expect(groupPathAllowed(p), p).toBe(false);
  });
  it("follows the pages list: a later page becomes allowed by being added there", () => {
    expect(groupPathAllowed("/group/projects", ["home", "contacts", "projects"])).toBe(true);
    expect(groupPagePaths()).toEqual(["/group", "/group/more", "/group/inbox", "/group/messages", "/group/texts", "/group/calendar", "/group/finance", "/group/projects", "/group/contacts"]);
    expect(GROUP_PAGES).toEqual(["home", "inbox", "messages", "texts", "calendar", "finance", "projects", "contacts"]);
    expect(GROUP_FIXED_PAGES).toEqual(["home", "messages", "contacts"]);
  });
});

describe("groupPathAllowed: the open mail of the one Messages page (T-401)", () => {
  it("allows /group/messages/<CODE>/<id> exactly like /group/inbox/<CODE>/<id>, and nothing else deeper", () => {
    for (const p of ["/group/messages/AA/abc", "/group/messages/AA/a%40b", "/group/messages/AA/abc/", "/group/inbox/AA/abc"]) expect(groupPathAllowed(p), p).toBe(true);
    for (const p of ["/group/messages/aa/abc", "/group/messages/AA/%2e%2e", "/group/messages/AA/a%2Fb", "/group/messages/AA", "/group/messages/AA/abc/x", "/group/texts/AA/abc"]) expect(groupPathAllowed(p), p).toBe(false);
  });
  it("T-401: the group menu pages have one Messages entry; the three message addresses stay valid pages", () => {
    expect(GROUP_MENU_PAGES).toEqual(["home", "messages", "calendar", "finance", "projects", "contacts"]);
    expect(GROUP_SIDE_MENU).toEqual(["home", "messages", "calendar", "claude", "chatgpt", "finance", "projects", "contacts", "settings"]);
    for (const p of ["/group/inbox", "/group/messages", "/group/texts"]) expect(groupPathAllowed(p, GROUP_PAGES), p).toBe(true);
    expect(groupMenuKey("inbox")).toBe("messages");
    expect(groupMenuKey("texts")).toBe("messages");
    expect(groupMenuKey("calendar")).toBe("calendar");
  });
});

describe("the selected entry for each address (T-346)", () => {
  it("Mail, Teams and Messages are selected by their first path segment; the group's pages are the same in the group scope", () => {
    for (const [path, key] of [["/PKG/inbox", "inbox"], ["/PKG/inbox/abc123", "inbox"], ["/PKG/messages", "messages"], ["/PKG/messages/", "messages"], ["/PKG/texts", "texts"], ["/PKG/calendar", "calendar"]] as const) {
      expect(activeKeyIn("/PKG", path), path).toBe(key);
    }
    for (const [path, key] of [["/group/inbox", "inbox"], ["/group/messages", "messages"], ["/group/texts", "texts"]] as const) expect(activeKeyIn("/group", path), path).toBe(key);
    // the group is open for those three and closed for any other page
    for (const key of ["inbox", "messages", "texts"] as const) expect(menuGroupOf(menuKeyFor(key))?.id).toBe("conversations");
    for (const key of ["home", "calendar", "settings", "approvals"] as const) expect(menuGroupOf(menuKeyFor(key))).toBeNull();
  });
});
