// @vitest-environment jsdom
// T-230 B: each route's loading skeleton has the shape of its page, so the swap to content does not jump.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ListSkeleton, PageSkeleton } from "./page-skeleton";

afterEach(cleanup);

describe("PageSkeleton", () => {
  it("defaults to the Home grid: a 2/3 + 1/3 row, no KPI bar (T-345), then two slim (h-12) blocks", () => {
    render(<PageSkeleton />);
    const s = screen.getByTestId("page-skeleton");
    expect(s.dataset.variant).toBe("home");
    expect(s.querySelector(".lg\\:grid-cols-5")).toBeNull();
    expect(screen.queryByTestId("kpi-skeleton")).toBeNull();
    expect(s.querySelector(".h-10")).toBeNull();
    expect(s.querySelector(".lg\\:col-span-2")).not.toBeNull();
    const row3 = screen.getByTestId("news-skeleton-row");
    expect(row3.className).toMatch(/\bmd:grid-cols-2\b/);
    expect(row3.children).toHaveLength(2);
    expect([...row3.children].every((c) => /\bh-12\b/.test(c.className) && !/\bh-56\b/.test(c.className))).toBe(true);
  });

  it("Settings: a 200px sub-nav column beside the sections, no figure row", () => {
    render(<PageSkeleton variant="settings" />);
    const s = screen.getByTestId("page-skeleton");
    expect(s.querySelector(".lg\\:grid-cols-\\[200px_minmax\\(0\\,1fr\\)\\]")).not.toBeNull();
    expect(s.querySelector(".lg\\:grid-cols-4")).toBeNull();
  });

  it("Get started: the 280px rail from xl (as in the wizard) and one panel", () => {
    render(<PageSkeleton variant="setup" />);
    const s = screen.getByTestId("page-skeleton");
    expect(s.querySelector(".xl\\:grid-cols-\\[280px_minmax\\(0\\,1fr\\)\\]")).not.toBeNull();
    expect(s.querySelector(".lg\\:grid-cols-4")).toBeNull();
  });

  it("list pages: a column of cards; every variant is a busy status with no text but 'Loading'", () => {
    for (const variant of ["home", "settings", "setup", "list"] as const) {
      cleanup();
      render(<PageSkeleton variant={variant} />);
      const s = screen.getByRole("status");
      expect(s.getAttribute("aria-busy")).toBe("true");
      expect(s.textContent).toBe("Loading");
    }
  });
});

describe("ListSkeleton (T-349: the Mail list pane)", () => {
  it("is the card column only: one status, no header blocks", () => {
    const { container } = render(<ListSkeleton />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(container.querySelectorAll("[aria-hidden]")).toHaveLength(3);
    expect(container.querySelector(".h-8")).toBeNull();
  });
});
