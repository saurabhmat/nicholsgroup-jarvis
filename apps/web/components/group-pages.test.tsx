// @vitest-environment jsdom
// T-307 (spec 10.4, 11.5, 16 tests 2, 4, 21): the group pages as they render. Each page awaits loadGroup (mocked here: the access check itself is tests/group-page.test.ts).
// Synthetic names only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

const loadGroup = vi.fn();
vi.mock("@/lib/group-page", () => ({ loadGroup: () => loadGroup() }));
const firstNameFor = vi.fn();
vi.mock("@/lib/first-name", () => ({ firstNameFor: (...a: unknown[]) => firstNameFor(...a) }));
vi.mock("@/lib/guards", () => ({ guards: async () => ({ marker: "guards" }) }));
vi.mock("@/components/home-auto-refresh", () => ({ HomeAutoRefresh: () => <span data-testid="auto-refresh" /> }));
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => <span data-testid="theme" /> }));
vi.mock("@/components/sign-out-form", () => ({ SignOutForm: ({ children }: { children: ReactNode }) => <form data-testid="sign-out">{children}</form> }));
vi.mock("../app/sign-in/actions", () => ({ signOut: async () => undefined }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const AA = { laneId: "AA", name: "Alpha Co", dataPlane: "core" as const };
const BB = { laneId: "BB", name: "Beta Co", dataPlane: "core" as const };
const GROUP = { name: "Sample Group", members: [AA, BB], lanes: [AA, BB], userId: "u1" };

afterEach(cleanup);
beforeEach(() => {
  loadGroup.mockReset().mockResolvedValue(GROUP);
  firstNameFor.mockReset().mockResolvedValue("Sam");
});

describe("group Home (header only)", () => {
  it("shows the date and the group's name, the greeting with the first name, and the refresh; nothing else", async () => {
    const { default: Page } = await import("../app/group/page");
    const { container } = render(await Page());
    expect(container.querySelector('[data-slot="page-eyebrow"]')?.textContent).toMatch(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2} · Sample Group$/);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^Good (morning|afternoon|evening), Sam$/);
    expect(screen.getByTestId("auto-refresh")).toBeTruthy();
    expect(container.querySelectorAll("section, a, button")).toHaveLength(0); // the merged sections are T-308 to T-310
    expect(loadGroup).toHaveBeenCalled(); // the page re-checks access itself
  });

  it("asks for the first name through the FIRST member's lane, with the group's own guards", async () => {
    const { default: Page } = await import("../app/group/page");
    await Page();
    expect(firstNameFor).toHaveBeenCalledWith({ marker: "guards" }, "AA");
  });

  it("no name readable: just the greeting", async () => {
    firstNameFor.mockResolvedValue(undefined);
    const { default: Page } = await import("../app/group/page");
    render(await Page());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^Good (morning|afternoon|evening)$/);
  });

  it("a refused group (loadGroup redirects) renders nothing", async () => {
    loadGroup.mockRejectedValue(new Error("REDIRECT /"));
    const { default: Page } = await import("../app/group/page");
    await expect(Page()).rejects.toThrow("REDIRECT /");
  });
});

describe("group Contacts", () => {
  it("is the same placeholder a company shows, under the group's name", async () => {
    const { default: Page } = await import("../app/group/contacts/page");
    const { container } = render(await Page());
    expect(container.querySelector('[data-slot="page-eyebrow"]')?.textContent).toBe("Sample Group");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Contacts");
    expect(container.textContent).toContain("Contacts are not set up yet");
    expect(loadGroup).toHaveBeenCalled();
  });
});

describe("group More (iPhone)", () => {
  it("lists Contacts, then 'Open a company' with one link per member, then theme and sign-out", async () => {
    const { default: Page } = await import("../app/group/more/page");
    const { container } = render(await Page());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("More");
    const links = screen.getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Contacts", "/group/contacts"],
      ["Alpha Co", "/AA"],
      ["Beta Co", "/BB"],
    ]);
    expect(within(container).getByRole("heading", { level: 2 }).textContent).toBe("Open a company");
    expect(screen.getByTestId("theme")).toBeTruthy();
    expect(screen.getByTestId("sign-out")).toBeTruthy();
  });

  it("links only to companies the group check returned (a person with a third company outside the group sees no link to it)", async () => {
    loadGroup.mockResolvedValue({ ...GROUP, members: [AA, BB], lanes: [AA, BB, { laneId: "CC", name: "Gamma Co", dataPlane: "core" }] });
    const { default: Page } = await import("../app/group/more/page");
    render(await Page());
    expect(screen.queryByText("Gamma Co")).toBeNull();
  });
});
