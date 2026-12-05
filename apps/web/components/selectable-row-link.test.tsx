// @vitest-environment jsdom
// T-365: read ahead on intent, as the row link does it: the link's prefetch is off until the pointer has rested 120 ms (or focus, or touch start), a leave cancels, at most 3 at a time.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/PKG/inbox", useSearchParams: () => new URLSearchParams("") }));
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children, ...rest }: { href: string; prefetch?: boolean | null; children: ReactNode } & Record<string, unknown>) => (
    <a href={href} data-prefetch={String(prefetch)} onClick={rest.onClick as never} onPointerEnter={rest.onPointerEnter as never} onPointerLeave={rest.onPointerLeave as never} onFocus={rest.onFocus as never} onTouchStart={rest.onTouchStart as never}>
      {children}
    </a>
  ),
}));

import { HOLD_MS } from "@/lib/read-ahead";
import { SelectableRowLink } from "./selectable-row-link";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  act(() => void vi.advanceTimersByTime(HOLD_MS + 1)); // the page's places free up between tests
  vi.useRealTimers();
});

const ids = ["a", "b", "c", "d", "e"];
const renderRows = () =>
  render(
    <>
      {ids.map((id) => (
        <SelectableRowLink key={id} href={`/PKG/inbox/${id}`} prefetch={false} className="x">
          Mail {id}
        </SelectableRowLink>
      ))}
    </>,
  );
const pf = (id: string) => screen.getByRole("link", { name: `Mail ${id}` }).getAttribute("data-prefetch");

describe("read ahead on intent", () => {
  it("off at first; a rest of 120 ms switches that link only; a leave before it cancels", () => {
    renderRows();
    for (const id of ids) expect(pf(id)).toBe("false");
    fireEvent.pointerEnter(screen.getByRole("link", { name: "Mail a" }));
    act(() => void vi.advanceTimersByTime(119));
    expect(pf("a")).toBe("false");
    act(() => void vi.advanceTimersByTime(1));
    expect(pf("a")).toBe("true");
    expect(pf("b")).toBe("false");
    fireEvent.pointerEnter(screen.getByRole("link", { name: "Mail b" }));
    act(() => void vi.advanceTimersByTime(100));
    fireEvent.pointerLeave(screen.getByRole("link", { name: "Mail b" }));
    act(() => void vi.advanceTimersByTime(500));
    expect(pf("b")).toBe("false");
  });

  it("focus and touch start act at once; never more than 3 in flight; a place frees after the hold", () => {
    renderRows();
    fireEvent.focus(screen.getByRole("link", { name: "Mail a" }));
    fireEvent.touchStart(screen.getByRole("link", { name: "Mail b" }));
    fireEvent.focus(screen.getByRole("link", { name: "Mail c" }));
    expect([pf("a"), pf("b"), pf("c")]).toEqual(["true", "true", "true"]);
    fireEvent.focus(screen.getByRole("link", { name: "Mail d" }));
    expect(pf("d")).toBe("false");
    act(() => void vi.advanceTimersByTime(HOLD_MS));
    fireEvent.focus(screen.getByRole("link", { name: "Mail e" }));
    expect(pf("e")).toBe("true");
  });
});
