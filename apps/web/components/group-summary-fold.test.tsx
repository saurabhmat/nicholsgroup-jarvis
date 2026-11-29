// @vitest-environment jsdom
// T-310 (spec 10.4, P-8): the summary card is a native <details>, closed until a wide screen opens it after mount, and it stores nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { GroupSummaryFold } from "./group-summary-fold";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const media = (matches: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));

describe("GroupSummaryFold", () => {
  it("a phone-width screen leaves it folded under its title", () => {
    media(false);
    const { container } = render(<GroupSummaryFold title="Alpha Co summary">body</GroupSummaryFold>);
    expect(container.querySelector("details")?.open).toBe(false);
    expect(container.querySelector("summary")?.textContent).toBe("Alpha Co summary");
  });
  it("a wide screen opens it once after mount", () => {
    media(true);
    const { container } = render(<GroupSummaryFold title="Alpha Co summary">body</GroupSummaryFold>);
    expect(container.querySelector("details")?.open).toBe(true);
  });
  it("it keeps no state: nothing is written to sessionStorage or localStorage", () => {
    media(true);
    const set = vi.spyOn(Storage.prototype, "setItem");
    const { container } = render(<GroupSummaryFold title="Alpha Co summary">body</GroupSummaryFold>);
    container.querySelector("details")?.dispatchEvent(new Event("toggle"));
    expect(set).not.toHaveBeenCalled();
    expect(sessionStorage.length + localStorage.length).toBe(0);
  });
  it("a visible open/close marker exists inside the summary: aria-hidden, hidden from 768 px, turning when open, and the summary keeps its accessible name", () => {
    media(false);
    const { container, getByText } = render(<GroupSummaryFold title="Alpha Co summary">body</GroupSummaryFold>);
    const summary = container.querySelector("summary") as HTMLElement;
    const marker = summary.querySelector("svg[data-testid='group-fold-marker']") as SVGElement;
    expect(marker).not.toBeNull();
    expect(marker.getAttribute("aria-hidden")).toBe("true");
    expect(marker.getAttribute("class")).toContain("md:hidden");
    expect(marker.getAttribute("class")).toContain("group-open/fold:rotate-180");
    expect(container.querySelector("details")?.className).toContain("group/fold"); // the named group the marker's variant reads
    expect(summary.textContent).toBe("Alpha Co summary"); // the svg adds no text: the accessible name is still the title
    expect(getByText("Alpha Co summary").tagName).toBe("H2");
  });
});
