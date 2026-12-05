// @vitest-environment jsdom
// T-364: the shared joined control: as wide as its entries (never stretched), scrolls inside itself, never wraps; the active entry is filled; a menu above the limit.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JoinedControl, type JoinedEntry } from "./joined-control";

afterEach(cleanup);
const entries = (n: number, active = 0): JoinedEntry[] => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, label: `Entry ${i}`, active: i === active, href: `/x?e=${i}`, title: `Full ${i}` }));

describe("JoinedControl", () => {
  it("a strip: exactly as wide as its entries, scrolls inside itself, no wrap, no filler", () => {
    render(<JoinedControl label="Filter" entries={entries(3, 1)} />);
    const nav = screen.getByRole("navigation", { name: "Filter" });
    const cls = nav.className.split(" ");
    for (const c of ["inline-flex", "w-fit", "max-w-full", "overflow-x-auto"]) expect(cls).toContain(c);
    expect(cls).not.toContain("flex-wrap");
    expect(cls).not.toContain("w-full");
    expect(cls.some((c) => c.startsWith("gap-"))).toBe(false); // no gap showing a background between entries
    expect(nav.getAttribute("data-variant")).toBe("strip");
    const links = screen.getAllByRole("link");
    for (const l of links) expect(l.className).toContain("whitespace-nowrap");
    expect(links[1]?.getAttribute("aria-current")).toBe("page");
    expect(links[1]?.className).toContain("bg-primary");
    expect(links[0]?.className).not.toContain("bg-primary");
    expect(links[0]?.getAttribute("title")).toBe("Full 0");
  });

  it("buttons: the pressed entry is marked and a click selects", () => {
    const pick = vi.fn();
    render(<JoinedControl label="Account" entries={[{ key: "a", label: "A", active: true, onSelect: pick }, { key: "b", label: "B", active: false, onSelect: pick }]} />);
    expect(screen.getByRole("group", { name: "Account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "A" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("above the limit it is a menu (a details with the current choice), at the limit a strip", () => {
    render(<JoinedControl label="Account" entries={entries(5)} menuAbove={5} />);
    expect(screen.getByRole("navigation", { name: "Account" }).getAttribute("data-variant")).toBe("strip");
    cleanup();
    render(<JoinedControl label="Account" entries={entries(6, 2)} menuAbove={5} />);
    const nav = screen.getByRole("navigation", { name: "Account" });
    expect(nav.getAttribute("data-variant")).toBe("menu");
    const menu = screen.getByTestId("joined-menu") as HTMLDetailsElement;
    expect(menu.querySelector("summary")?.textContent).toContain("Entry 2");
    expect(menu.open).toBe(false);
    menu.open = true;
    fireEvent.click(screen.getAllByRole("link")[0] as HTMLElement); // a choice closes it
    expect(menu.open).toBe(false);
  });

  it("the default limit is more than four entries", () => {
    render(<JoinedControl label="Four" entries={entries(5)} />);
    expect(screen.getByRole("navigation", { name: "Four" }).getAttribute("data-variant")).toBe("strip");
    cleanup();
    render(<JoinedControl label="Six" entries={entries(6)} />);
    expect(screen.getByRole("navigation", { name: "Six" }).getAttribute("data-variant")).toBe("menu");
  });
});
