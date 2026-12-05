// @vitest-environment jsdom
// T-360: the error screens of the Mail route: "Try again" calls retry (or reset), the card says only the fixed sentence, never the error's text or digest.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useParams: () => ({ laneId: "PKG" }), usePathname: () => "/PKG/inbox/m1", useRouter: () => ({ back: vi.fn() }) }));

import ReaderError from "../app/[laneId]/inbox/@reader/[messageId]/error";
import SlotError from "../app/[laneId]/inbox/@reader/error";
import InboxError from "../app/[laneId]/inbox/error";
import GroupInboxError from "../app/group/inbox/error";

afterEach(cleanup);
const boom = Object.assign(new Error("secret subject ann@acme.test"), { digest: "d1g3st" });

describe("the Mail route's error screens", () => {
  it.each([
    ["the pane's mail", ReaderError],
    ["the pane's slot", SlotError],
  ])("%s: the quiet card with Close and 'Try again' (retry is called); the error's message and digest are not drawn", (_n, Screen) => {
    const retry = vi.fn();
    const { container } = render(<Screen error={boom} retry={retry} />);
    expect(screen.getByTestId("mail-pane-error").textContent).toContain("This mail could not be opened just now.");
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/PKG/inbox");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toMatch(/secret|ann@acme|d1g3st/);
  });

  it("an older runtime that gives only reset: 'Try again' calls reset", () => {
    const reset = vi.fn();
    render(<ReaderError error={boom} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("the group's Mail: the same card with a plain link back to the group's Mail; nothing of the error", () => {
    const { container } = render(<GroupInboxError />);
    expect(screen.getByTestId("mail-pane-error").textContent).toContain("This mail could not be opened just now.");
    expect(screen.getByTestId("mail-pane-retry").getAttribute("href")).toBe("/group/inbox");
    expect(container.textContent).not.toMatch(/secret|ann@acme|d1g3st/);
  });

  it.each([
    ["the list side", InboxError],
  ])("%s: the same card without a Close link", (_n, Screen) => {
    const retry = vi.fn();
    const { container } = render(<Screen error={boom} retry={retry} />);
    expect(screen.getByTestId("mail-pane-error")).toBeTruthy();
    expect(screen.queryByTestId("mail-pane-close")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toMatch(/secret|ann@acme|d1g3st/);
  });
});
