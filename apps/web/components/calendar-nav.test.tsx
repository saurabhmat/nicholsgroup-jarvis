// @vitest-environment jsdom
// T-363: the Calendar's toolbar (order, marks, addresses) and the pending state (the pressed control is marked at once, the old grid stays, aria-busy, a progress line).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const mock = vi.hoisted(() => ({ pending: null as string | null }));
// next/link's pending status belongs to the link it is drawn inside: this stand-in gives the same shape (a real <a>, and a hook that knows which link it is in)
vi.mock("next/link", async () => {
  const React = await import("react");
  const Here = React.createContext("");
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const Link = ({ href, children, scroll: _scroll, ...rest }: { href: string; children: React.ReactNode; scroll?: boolean } & Record<string, unknown>) => React.createElement(Here.Provider, { value: href }, React.createElement("a", { href, ...rest }, children));
  return { default: Link, useLinkStatus: () => {
      const here = React.useContext(Here);
      return { pending: mock.pending !== null && mock.pending === here };
    },
  };
});

import { CalendarFrame } from "./calendar-nav";
import { Toolbar } from "./calendar-page";
import { periodFor, type Ymd } from "@/lib/calendar-time";

afterEach(() => {
  cleanup();
  mock.pending = null;
});
const TODAY: Ymd = "2026-11-23";
const BASE = "/PKG/calendar";
const ui = () => (
  <CalendarFrame testId="calendar" header={<Toolbar base={BASE} today={TODAY} period={periodFor("week", TODAY)} />}>
    <div data-testid="old-grid">the week</div>
  </CalendarFrame>
);

describe("T-363 the Calendar toolbar", () => {
  it("the joined Day / Week / Month control is at the left beside the title; Today sits with the arrows at the right", () => {
    render(ui());
    const views = screen.getByTestId("calendar-views");
    const title = screen.getByTestId("calendar-title");
    const steps = screen.getByTestId("calendar-steps");
    expect(views.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(views).getAllByRole("link").map((a) => a.textContent)).toEqual(["Day", "Week", "Month"]);
    expect(within(steps).getAllByRole("link").map((a) => a.getAttribute("aria-label") ?? a.textContent)).toEqual(["Today", "Previous week", "Next week"]);
    expect(within(views).getByText("Week").getAttribute("aria-current")).toBe("page"); // the current view
    expect(within(views).getByText("Day").getAttribute("aria-current")).toBeNull();
  });

  it("every link address is unchanged (view and date only)", () => {
    render(ui());
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      `${BASE}?view=day&date=2026-11-23`,
      `${BASE}?view=week&date=2026-11-23`,
      `${BASE}?view=month&date=2026-11-23`,
      `${BASE}?view=week&date=${TODAY}`,
      `${BASE}?view=week&date=2026-11-16`,
      `${BASE}?view=week&date=2026-11-30`,
    ]);
  });

  it("while a view change is pending the pressed control is marked, the old grid stays (dimmed, aria-busy) and the progress line runs", () => {
    const { rerender } = render(ui());
    expect(screen.getByTestId("calendar-body").getAttribute("aria-busy")).toBeNull();
    expect(screen.getByTestId("calendar-progress").getAttribute("data-busy")).toBe("false");
    mock.pending = `${BASE}?view=month&date=2026-11-23`;
    rerender(ui());
    const views = screen.getByTestId("calendar-views");
    expect(within(views).getByText("Month").getAttribute("aria-current")).toBe("page"); // marked at once
    expect(within(views).getByText("Week").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("old-grid").textContent).toBe("the week"); // never a blank page
    expect(screen.getByTestId("calendar-body").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("calendar-body").className).toContain("opacity-60");
    expect(screen.getByTestId("calendar-progress").getAttribute("data-busy")).toBe("true");
    mock.pending = null;
    rerender(ui());
    expect(screen.getByTestId("calendar-body").getAttribute("aria-busy")).toBeNull();
    expect(within(screen.getByTestId("calendar-views")).getByText("Week").getAttribute("aria-current")).toBe("page");
  });

  it("a pressed arrow or Today marks itself and dims the grid; the view control keeps the current view", () => {
    const { rerender } = render(ui());
    mock.pending = `${BASE}?view=week&date=2026-11-30`;
    rerender(ui());
    expect(screen.getByLabelText("Next week").getAttribute("data-pending")).toBe("true");
    expect(screen.getByTestId("calendar-body").getAttribute("aria-busy")).toBe("true");
    expect(within(screen.getByTestId("calendar-views")).getByText("Week").getAttribute("aria-current")).toBe("page");
  });
});
