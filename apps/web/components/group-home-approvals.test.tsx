// @vitest-environment jsdom
// T-309 (spec 9.3): the approvals line of one company on the group Home. A count and a link into that company's own Approvals page; nothing else, nothing added across companies.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LaneResult } from "@/lib/group-home";
import { GroupApprovalLine } from "./group-home-approvals";

afterEach(cleanup);
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const res = (c: { laneId: string; laneName: string }, state: "ok" | "unavailable" | "hidden" | "no_access", value = 0): Promise<LaneResult<number>> => Promise.resolve(state === "ok" ? { ...c, state, value } : { ...c, state });

describe("GroupApprovalLine", () => {
  it("'{Company}: 2 approvals waiting' with Review into that company's Approvals; one is singular", async () => {
    render(await GroupApprovalLine({ result: res(AA, "ok", 2), companies: [AA, BB] }));
    expect(screen.getByText("Alpha Co: 2 approvals waiting")).toBeTruthy();
    const review = screen.getByRole("link", { name: "Review approvals in Alpha Co" });
    expect([review.textContent, review.getAttribute("href")]).toEqual(["Review", "/AA/approvals"]);
    cleanup();
    render(await GroupApprovalLine({ result: res(BB, "ok", 1), companies: [AA, BB] }));
    expect(screen.getByText("Beta Co: 1 approval waiting")).toBeTruthy();
  });
  it("hidden at 0, and for a company that hides Approvals, is refused or failed: nothing is drawn", async () => {
    for (const r of [res(AA, "ok", 0), res(AA, "hidden"), res(AA, "no_access"), res(AA, "unavailable")]) {
      const { container } = render(await GroupApprovalLine({ result: r, companies: [AA, BB] }));
      expect(container.innerHTML).toBe("");
    }
  });
  it("no approve, edit or reject control, and no text of the approval", async () => {
    const { container } = render(await GroupApprovalLine({ result: res(AA, "ok", 3), companies: [AA, BB] }));
    expect(container.querySelectorAll("button, form, input")).toHaveLength(0);
    expect(container.querySelectorAll("a")).toHaveLength(1);
  });
  it("the code is added only when two companies share a name", async () => {
    render(await GroupApprovalLine({ result: res(AA, "ok", 2), companies: [AA, { laneId: "DD", laneName: "Alpha Co" }] }));
    expect(screen.getByText("Alpha Co (AA): 2 approvals waiting")).toBeTruthy();
  });
});
