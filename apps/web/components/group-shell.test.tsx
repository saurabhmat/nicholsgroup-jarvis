// @vitest-environment jsdom
// T-307 (spec 10.2, 10.3, 16 tests 2, 3, 21): the web Shell in the group scope and on a company page with the group offered, plus the wiring of the two layouts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

let pathname = "/group";
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => ({ refresh: () => undefined }) }));
const refreshDot = vi.fn(async () => undefined);
vi.mock("@/lib/messages-activity-client", () => ({ dotSnapshot: () => true, refreshDot: (...a: unknown[]) => refreshDot(...(a as [])), subscribeDot: () => () => undefined }));
vi.mock("@/lib/reply-draft-store", () => ({ clearAllDrafts: () => undefined }));

const { Shell } = await import("./shell");
const { groupScope } = await import("@nichols/ui");

const LANES = [
  { laneId: "AA", name: "Alpha Co" },
  { laneId: "BB", name: "Beta Co" },
];
const BRAND = { wordmark: "Brand", product: "Portal" };
afterEach(() => {
  cleanup();
  refreshDot.mockClear();
});

describe("Shell, group scope", () => {
  it("shows the group pages only, and no Messages dot anywhere (the dot is per company)", () => {
    pathname = "/group";
    render(
      <Shell brand={BRAND} lanes={LANES} scope={groupScope("Sample Group")} signOut={async () => undefined}>
        <h1>Content</h1>
      </Shell>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Messages", "Calendar", "Finance", "Tasks", "Contacts"]); // T-401: one "Messages" entry in place of Mail, Teams and Messages
    expect(refreshDot).not.toHaveBeenCalled();
    expect(screen.getAllByText("Settings, approvals and the assistant are in each company.")).toHaveLength(1);
  });

  it("T-312 / T-315: with no member showing Calendar or Messages the menu and the tabs have neither; with Calendar the phone gets its tab", () => {
    pathname = "/group";
    const { unmount } = render(
      <Shell brand={BRAND} lanes={LANES} scope={groupScope("Sample Group", ["home", "contacts"])} signOut={async () => undefined}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Contacts"]);
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "More"]);
    unmount();
    render(
      <Shell brand={BRAND} lanes={LANES} scope={groupScope("Sample Group", ["home", "calendar", "contacts"])} signOut={async () => undefined}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(within(screen.getByRole("navigation", { name: "Tabs" })).getAllByRole("link").map((l) => l.textContent)).toEqual(["Home", "Calendar", "More"]);
  });
});

describe("Shell, company scope", () => {
  it("keeps the Messages dot (per company) and adds only the group item when offered", () => {
    pathname = "/AA/inbox";
    render(
      <Shell brand={BRAND} lanes={LANES} scope={{ kind: "lane", laneId: "AA" }} group={{ name: "Sample Group", href: "/group" }} signOut={async () => undefined}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(refreshDot).toHaveBeenCalledWith("AA");
    const lists = [...document.querySelectorAll('[data-slot="lane-switcher"] ul')];
    expect(lists).toHaveLength(2);
    for (const ul of lists) expect([...ul.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/group", "/AA", "/BB"]); // T-387: Home, whatever page is open
  });

  it("without the group item the list is exactly the companies", () => {
    pathname = "/AA";
    render(
      <Shell brand={BRAND} lanes={LANES} scope={{ kind: "lane", laneId: "AA" }} signOut={async () => undefined}>
        <h1>Content</h1>
      </Shell>,
    );
    for (const ul of document.querySelectorAll('[data-slot="lane-switcher"] ul')) expect([...ul.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/AA", "/BB"]);
  });
});

describe("layout wiring (source)", () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
  it("the company layout offers the group only through groupLanes on the lane list it already loaded, and passes the lane scope", () => {
    const src = read("app/[laneId]/layout.tsx");
    expect(src).toMatch(/groupLanes\(lane\.lanes, readGroupSetting\(\)\)/);
    expect(src).toMatch(/scope=\{\{ kind: "lane", laneId: lane\.laneId \}\}/);
    expect(src).not.toMatch(/listLanes/); // no extra read
  });
  it("the group layout runs the group's own access check and passes the group scope, with every allowed company in the list", () => {
    const src = read("app/group/layout.tsx");
    expect(src).toMatch(/await loadGroup\(\)/);
    expect(src).toMatch(/readGroupModules\(group\)/); // Inbox, Calendar, Finance and Messages only when a member shows the module
    // T-325: the shell is drawn with the fixed entries; the optional ones arrive as a promise (`latePages`) and are never awaited by the layout
    expect(src).toMatch(/scope=\{groupScope\(group\.name, GROUP_FIXED_PAGES\)\}/);
    expect(src).toMatch(/latePages=\{late\}/);
    expect(src).not.toMatch(/await readGroupModules/);
    expect(src).toMatch(/group\.lanes\.map/);
    expect(src).not.toMatch(/MessagesDot/);
  });
});
