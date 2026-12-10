// Navigation as data (T-023; T-024 adjusts this table, not the components). Labels are generic: no company names.
// T-271 (Saurabh, Nov 23, 2026): one side menu for every company. "Tasks" is the Projects page renamed (its URL segment stays `projects`). Get started / AI brain,
// Approvals and Assistant keep their pages but have no menu entry: they are reached from Settings (SETTINGS_PAGES) until their final
// place is decided. Claude and ChatGPT open the vendors' own chat; Contacts is a placeholder.
// T-346 (Saurabh, Dec 2, 2026, D-103 (b)): the entry "Inbox" becomes the parent "Messages" with Mail (`inbox`), Teams (`messages`) and Messages (`texts`, phone
// numbers such as WhatsApp later) under it. The parent is not a page (MENU_GROUPS); every address stays as it was, `/texts` is new.
// Search and Commitments stay hidden in the pilot, so they have no entry here and no route.

export type NavKey = "home" | "inbox" | "messages" | "texts" | "calendar" | "claude" | "chatgpt" | "finance" | "projects" | "contacts" | "settings" | "onboarding" | "approvals" | "assistant";

export type NavItem = {
  key: NavKey;
  label: string;
  /** Path segment after the lane; "" is the lane home. */
  segment: string;
  /** Shown by the placeholder page until the real module replaces it. */
  placeholder: { title: string; description: string };
  /** Page title: `lead`, then `accent` in the serif italic (the prototype's accent word). Home is built by `homeHeading`. */
  heading: { lead: string; accent?: string };
};

/** Every page of a lane: the side menu entries in menu order, then the pages reached from Settings. */
export const NAV_ITEMS: readonly NavItem[] = [
  { key: "home", label: "Home", segment: "", placeholder: { title: "Home is not set up yet", description: "Your daily briefing will appear here once the company is connected." }, heading: { lead: "Good morning" } },
  { key: "inbox", label: "Mail", segment: "inbox", placeholder: { title: "Mail is not set up yet", description: "Mail appears here once a mailbox is connected." }, heading: { lead: "Mail" } },
  { key: "messages", label: "Teams", segment: "messages", placeholder: { title: "Teams is not set up yet", description: "Microsoft Teams chats appear here once Teams is connected." }, heading: { lead: "Teams" } },
  { key: "texts", label: "Messages", segment: "texts", placeholder: { title: "Messages are not set up yet", description: "Messages from a phone number, such as WhatsApp, will appear here once one is connected." }, heading: { lead: "Messages" } },
  { key: "calendar", label: "Calendar", segment: "calendar", placeholder: { title: "Calendar is not set up yet", description: "Upcoming events appear here once a calendar is connected." }, heading: { lead: "Calendar" } },
  { key: "claude", label: "Claude", segment: "claude", placeholder: { title: "Claude is not set up yet", description: "Claude opens from here." }, heading: { lead: "Claude" } },
  { key: "chatgpt", label: "ChatGPT", segment: "chatgpt", placeholder: { title: "ChatGPT is not set up yet", description: "ChatGPT opens from here." }, heading: { lead: "ChatGPT" } },
  { key: "finance", label: "Finance", segment: "finance", placeholder: { title: "Finance is not set up yet", description: "Figures appear here once the accounting, payments and subscriber sources are connected." }, heading: { lead: "Finance", accent: "at a glance" } },
  { key: "projects", label: "Tasks", segment: "projects", placeholder: { title: "Tasks are not set up yet", description: "Tasks appear here, read-only, once the project board is connected." }, heading: { lead: "Tasks" } },
  { key: "contacts", label: "Contacts", segment: "contacts", placeholder: { title: "Contacts are not set up yet", description: "Your contacts will appear here once a contacts source is connected." }, heading: { lead: "Contacts" } },
  { key: "settings", label: "Settings", segment: "settings", placeholder: { title: "Settings are not set up yet", description: "Preferences and connection health will appear here." }, heading: { lead: "Settings" } },
  { key: "onboarding", label: "Get started", segment: "onboarding", placeholder: { title: "Setup is not available", description: "The guided setup is for the owner of this company." }, heading: { lead: "Set up your", accent: "brain" } },
  { key: "approvals", label: "Approvals", segment: "approvals", placeholder: { title: "Approvals are not set up yet", description: "Nothing is sent or changed until you approve it." }, heading: { lead: "Approvals", accent: "waiting for you" } },
  { key: "assistant", label: "Assistant", segment: "assistant", placeholder: { title: "Assistant is not set up yet", description: "Ask questions about this company once its sources are connected." }, heading: { lead: "Assistant" } },
];

/** A side menu entry that has entries under it (T-346). `children` are NavKeys, in menu order. The parent is not a page: it has no address. */
export type MenuGroupId = "conversations";
export type MenuGroup = { id: MenuGroupId; label: string; children: readonly NavKey[] };
export const MENU_GROUPS: readonly MenuGroup[] = [{ id: "conversations", label: "Messages", children: ["inbox", "messages", "texts"] }];

/** Leaf order of the desktop side menu (T-271, T-346); a group's children are consecutive and take the group's place. The same list for every company; a company's lane_config can still hide a module it does not use. */
export const SIDE_MENU: readonly NavKey[] = ["home", "inbox", "messages", "texts", "calendar", "claude", "chatgpt", "finance", "projects", "contacts", "settings"];

export type MenuEntry = { kind: "item"; key: NavKey } | { kind: "group"; group: MenuGroup; children: readonly NavKey[] };

/**
 * The entries to draw for the keys that are shown, in `order`: a group takes the place of its first child in the order; a group with no shown child is left out; a group keeps only its shown children
 * (in the group's own order). A key that is not shown is not drawn.
 */
export function menuEntries(shown: (key: NavKey) => boolean, order: readonly NavKey[] = SIDE_MENU, grouped = true): MenuEntry[] {
  const out: MenuEntry[] = [];
  const done = new Set<MenuGroupId>();
  for (const key of order) {
    const group = grouped ? menuGroupOf(key) : null;
    if (!group) {
      if (shown(key)) out.push({ kind: "item", key });
      continue;
    }
    if (done.has(group.id)) continue;
    done.add(group.id);
    const children = group.children.filter((c) => order.includes(c) && shown(c));
    if (children.length > 0) out.push({ kind: "group", group, children });
  }
  return out;
}

/** T-401: the Nichols Group side menu: one "Messages" entry (the `messages` key, drawn with the label "Messages" and the address `/group/messages`) in place of Mail, Teams and Messages; no menu group. */
export const GROUP_SIDE_MENU: readonly NavKey[] = SIDE_MENU.filter((k) => k !== "inbox" && k !== "texts");

/** T-401: what the group menu and the group tabs call a page: the group's one Messages entry is the `messages` key. */
export const GROUP_MESSAGES_LABEL = "Messages";

/** T-401: in the group scope the three message pages (`/group/inbox`, `/group/messages`, `/group/texts`) all select the one "Messages" entry. */
export function groupMenuKey(key: NavKey | "more" | null): NavKey | "more" | null {
  return key === "inbox" || key === "texts" ? "messages" : key;
}

/** The group a key belongs to, or null. */
export function menuGroupOf(key: NavKey | "more" | null): MenuGroup | null {
  if (key === null || key === "more") return null;
  return MENU_GROUPS.find((g) => g.children.includes(key)) ?? null;
}

/** Pages with no menu entry of their own, reached from Settings (T-271). While one of them is open, Settings is the selected entry. */
export const SETTINGS_PAGES: readonly NavKey[] = ["onboarding", "approvals", "assistant"];

/** Rows listed on the iPhone "More" page: the side menu entries that have no tab of their own, in menu order. */
export const MORE_ITEMS: readonly NavKey[] = ["chatgpt", "finance", "projects", "contacts", "settings"];

export type TabIconName = "home" | "mail" | "calendar" | "chat" | "more";

export type MobileTab = {
  key: NavKey | "more";
  label: string;
  segment: string;
  icon: TabIconName;
  covers: readonly NavKey[];
  /** T-346: the side menu group this tab stands for (it is drawn when any of its children is shown, and links to the first shown one). */
  group?: MenuGroupId;
};

/** iPhone bottom tabs (T-271, T-346): Home, Messages (Mail, Teams and Messages: the switch at the top of those pages), Calendar, Claude, then "More" for the rest and the pages under Settings. No back link on tabs. */
export const MOBILE_TABS: readonly MobileTab[] = [
  { key: "home", label: "Home", segment: "", icon: "home", covers: ["home"] },
  { key: "inbox", label: "Messages", segment: "inbox", icon: "mail", covers: ["inbox", "messages", "texts"], group: "conversations" },
  { key: "calendar", label: "Calendar", segment: "calendar", icon: "calendar", covers: ["calendar"] },
  { key: "claude", label: "Claude", segment: "claude", icon: "chat", covers: ["claude"] },
  { key: "more", label: "More", segment: "more", icon: "more", covers: [...MORE_ITEMS, ...SETTINGS_PAGES] },
];

/** Whether a tab other than More stands for `key` (the group More page lists only the pages no tab covers). */
export function coveredByTab(key: NavKey): boolean {
  return MOBILE_TABS.some((tab) => tab.key !== "more" && tab.covers.includes(key));
}

/** The side menu entry that is selected for a page: its own, or Settings for a page reached from Settings. */
export function menuKeyFor(key: NavKey | "more" | null): NavKey | "more" | null {
  return key !== null && key !== "more" && SETTINGS_PAGES.includes(key) ? "settings" : key;
}

const EASTERN_HOUR = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });

/** "Good morning" before 12:00, "Good afternoon" from 12:00 to 16:59, "Good evening" from 17:00, by America/New_York time whatever the viewer's zone (T-240). */
export function greetingFor(now: Date): "Good morning" | "Good afternoon" | "Good evening" {
  const hour = Number(EASTERN_HOUR.formatToParts(now).find((p) => p.type === "hour")?.value ?? "0") % 24;
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

/** Home page title. The name is optional: without one the title is just the greeting ("Good morning"). The greeting follows Eastern time of day (T-240). */
export function homeHeading(firstName: string | undefined, now: Date): { lead: string; accent?: string } {
  const name = firstName?.trim();
  const greeting = greetingFor(now);
  return name ? { lead: `${greeting},`, accent: name } : { lead: greeting };
}

/** Title for the iPhone header band: the heading of the active module, "More" for the More tab. */
export function pageHeading(key: NavKey | "more" | null, firstName?: string, now?: Date): { lead: string; accent?: string } {
  if (key === "more") return { lead: "More" };
  // T-243: this never reads the clock itself (a default `new Date()` ran on every page, in a component that can be prerendered): the
  // server passes the time. Without it Home's title is the neutral nav heading.
  if (key === "home") return now ? homeHeading(firstName, now) : navItem("home").heading;
  return key ? navItem(key).heading : { lead: "" };
}

export function navItem(key: NavKey): NavItem {
  const item = NAV_ITEMS.find((i) => i.key === key);
  if (!item) throw new Error(`unknown nav key ${key}`);
  return item;
}

/** `/PKG` or `/PKG/finance`. The lane code is the URL segment; callers pass a code from the validated lane list. */
export function laneHref(laneId: string, segment = ""): string {
  return segment === "" ? `/${laneId}` : `/${laneId}/${segment}`;
}

/**
 * The module key of a path under `base` (`/PKG`, or `/group`): `/PKG/finance/x` → "finance"; `/PKG` → "home"; `/PKG/more` → "more". Null for a path outside `base`
 * (the match is on whole segments: `/PKGX` is not under `/PKG`) or an unknown page.
 */
export function activeKeyIn(base: string, pathname: string): NavKey | "more" | null {
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return null;
  const segment = pathname.slice(base.length).split("/")[1] ?? "";
  if (segment === "more") return "more";
  return NAV_ITEMS.find((i) => i.segment === segment)?.key ?? null;
}

/** The module key of a path inside a lane (`/PKG/finance/x` → "finance"; `/PKG` → "home"; `/PKG/more` → "more"). */
export function activeKey(laneId: string, pathname: string): NavKey | "more" | null {
  return activeKeyIn(`/${laneId}`, pathname);
}

// ---------------------------------------------------------------- the group view (T-307, docs/specs/group-view.md 10)

/** Where the navigation points: one company, or the combined "group" view, which has only some of the pages. `name` is the group's display name (a deployment setting, never code). */
export type NavScope = { kind: "lane"; laneId: string } | { kind: "group"; name: string; pages: readonly NavKey[] };

/** The group scope for the shell and the More page: the one place the object is built. */
export function groupScope(name: string, pages: readonly NavKey[] = GROUP_MENU_PAGES): NavScope {
  return { kind: "group", name, pages };
}

/** The URL path of the combined view. A reserved lower-case segment that can never be a lane code (lane codes are upper case). */
export const GROUP_BASE = "/group";

/** The pages the group view has, in side menu order (the order of SIDE_MENU). Version 1: Home, Contacts; T-312 adds Calendar, T-315 Teams, T-313 Mail, T-314 Finance; T-379 Tasks (shown when a member has Monday enabled); T-346 adds the Messages placeholder. */
export const GROUP_PAGES: readonly NavKey[] = ["home", "inbox", "messages", "texts", "calendar", "finance", "projects", "contacts"];

/**
 * T-401 (Saurabh, Dec 10, 2026): the pages the group MENU offers: one "Messages" entry (`/group/messages`: mail, Teams and Signal in one list) in place of Mail, Teams and Messages. GROUP_PAGES above stays the list of valid
 * addresses (`/group/inbox` and `/group/texts` are still pages, linked from Group Home, but have no menu entry).
 */
export const GROUP_MENU_PAGES: readonly NavKey[] = ["home", "messages", "calendar", "finance", "projects", "contacts"];

/** T-325: the group pages that need no company module (always in the menu); the others are drawn once the modules of the companies are known. T-401: Messages is always shown (it holds Signal, which belongs to no module). */
export const GROUP_FIXED_PAGES: readonly NavKey[] = ["home", "messages", "contacts"];

/** The URL segments of the group's pages ("" = its Home), for the company switcher's "keep the page" rule. */
export function groupSegments(pages: readonly NavKey[] = GROUP_PAGES): string[] {
  return pages.map((k) => navItem(k).segment);
}

/** T-373: a company code in `/group/inbox/<CODE>/<id>` (upper-case letters); the reader page still compares it with the group's members, exactly. */
const GROUP_MAIL_CODE = /^[A-Z]{1,8}$/;
/** T-373: a message id as ONE path segment: the characters of the company route's id (letters, digits and `_=@.+:-`, as lib/inbox.ts's MESSAGE_ID) or a `%XX` escape (the id is encoded in every URL), never an encoded `/` or `\`, never `.` or `..`. */
const GROUP_MAIL_ID = /^(?:[A-Za-z0-9_.+:@=-]|%(?!2[fF]|5[cC]|[01][0-9A-Fa-f]|7[fF])[0-9A-Fa-f]{2}){1,1536}$/;
const groupMailIdOk = (id: string): boolean => {
  const plain = id.replace(/%2e/gi, "."); // an escaped dot is a dot
  return plain !== "." && plain !== ".." && GROUP_MAIL_ID.test(id);
};

/**
 * Whether `pathname` (a path under `/group`) is a page the group has: `/group` (with or without a trailing slash), `/group/more`, and one segment per entry of GROUP_PAGES
 * (`/group/contacts`); nothing deeper but `/group/inbox/<CODE>/<id>` (T-373) and `/group/messages/<CODE>/<id>` (T-401). The proxy answers every other `/group/...` path with a 404 before anything renders. ONE source: GROUP_PAGES (the nav) plus "more".
 */
export function groupPathAllowed(pathname: string, pages: readonly NavKey[] = GROUP_PAGES): boolean {
  if (pathname !== GROUP_BASE && !pathname.startsWith(`${GROUP_BASE}/`)) return false;
  const rest = pathname.slice(GROUP_BASE.length).split("/").slice(1);
  if (rest.length > 0 && rest[rest.length - 1] === "") rest.pop(); // one trailing slash
  if (rest.length === 0) return true;
  // T-373 (D-115): the deeper form, the open mail in the group Mail pane: `/group/inbox/<CODE>/<id>`; T-401: the same under the one Messages page, `/group/messages/<CODE>/<id>`. Nothing else is deeper.
  if (rest.length === 3) return (rest[0] === "inbox" || rest[0] === "messages") && GROUP_MAIL_CODE.test(rest[1] ?? "") && groupMailIdOk(rest[2] ?? "");
  if (rest.length > 1) return false;
  const segment = rest[0] ?? "";
  return segment === "more" || (segment !== "" && groupSegments(pages).includes(segment));
}

/** The URL paths of every page the group has, as `/group`, `/group/more`, ... (for the test that the pages and this list cannot drift). */
export function groupPagePaths(pages: readonly NavKey[] = GROUP_PAGES): string[] {
  return [GROUP_BASE, `${GROUP_BASE}/more`, ...groupSegments(pages).filter((x) => x !== "").map((x) => `${GROUP_BASE}/${x}`)];
}

/** `/PKG`, `/PKG/finance`, `/group`, `/group/contacts`: the link for `segment` in the scope. */
export function scopeHref(scope: NavScope, segment = ""): string {
  if (scope.kind === "lane") return laneHref(scope.laneId, segment);
  return segment === "" ? GROUP_BASE : `${GROUP_BASE}/${segment}`;
}

/** The module key of a path in the scope (the group's base is `/group`). */
export function activeKeyFor(scope: NavScope, pathname: string): NavKey | "more" | null {
  return activeKeyIn(scope.kind === "lane" ? `/${scope.laneId}` : GROUP_BASE, pathname);
}
