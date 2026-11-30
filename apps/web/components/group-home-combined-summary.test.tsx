// @vitest-environment jsdom
// T-319 (docs/specs/group-summary.md 5.4 - 5.6, 10 tests 1 - 4): the ONE combined card. Synthetic names only.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { SavedBriefingView } from "@/lib/briefing";
import type { BriefingRead, LaneResult } from "@/lib/group-home";
import { GroupCombinedSummary } from "./group-home-combined-summary";

afterEach(cleanup);
const NOW = new Date("2026-11-12T13:00:00Z");
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const saved = (lines: string[], priorities: string[], over: Partial<SavedBriefingView> = {}): SavedBriefingView => ({
  id: "b", status: "ready", trigger: "manual", preparedAt: "2026-11-12T12:00:00Z", windowFrom: "2026-11-11T12:00:00Z", windowTo: "2026-11-12T12:00:00Z", lastFailedAt: null, lastRunAt: null, refs: [],
  content: { lines, attention: [], deadlines: [{ text: "Send the plan", due: "2026-11-14", ref: null }], priorities: priorities.map((text) => ({ text, reason: "Due Friday", refs: [] })), replies: [{ ref: "r", status: "ready", context: "", text: "Draft reply text", proposalId: null }], moreReplies: [], notes: [] },
  ...over,
});
const read = (s: SavedBriefingView | null, over: Partial<BriefingRead> = {}): BriefingRead => ({ brief: { coverage: [] } as unknown as BriefingRead["brief"], saved: s, mail: { access: true, attention: [], more: 0, fresh: [], stillWaiting: [], money: [], mailboxOf: {} }, calendar: { access: false }, mailShown: true, calendarShown: true, isAdmin: true, ...over });
const ok = (c: typeof AA, r: BriefingRead): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state: "ok", value: r });
const draw = async (...rs: Promise<LaneResult<BriefingRead>>[]) => render(await GroupCombinedSummary({ results: rs, now: NOW }));

describe("GroupCombinedSummary", () => {
  it("one card 'Today at a glance', 'Across A and B', chips on priorities, company names over lines, no per-company card, no control", async () => {
    await draw(ok(AA, read(saved(["Alpha one.", "Alpha two.", "Alpha three."], ["Renew lease"]))), ok(BB, read(saved(["Beta one."], ["Hire analyst"]))));
    expect(screen.getAllByTestId("group-combined-summary")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Today at a glance");
    expect(screen.getByTestId("group-summary-across").textContent).toBe("Across Alpha Co and Beta Co");
    const items = screen.getAllByRole("listitem").filter((li) => li.getAttribute("data-testid")?.includes(":p"));
    expect(items.map((li) => within(li).getAllByTestId("company-chip").map((c) => c.textContent))).toEqual([["Alpha Co"], ["Beta Co"]]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Top priorities", "Alpha Co", "Beta Co"]);
    expect(screen.getByTestId("AA:line0").textContent).toBe("Alpha one.");
    expect(screen.getByText("More from Alpha Co").closest("details")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Full summary on Alpha Co Home/ }).getAttribute("href")).toBe("/AA");
    expect(screen.queryByText(/Regenerate|Updating summary/)).toBeNull();
    expect(document.querySelectorAll("button, form, input, textarea")).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Draft reply text|Send the plan/);
  });
  it("every sentence element carries one company (data-lane) and holds only that company's text", async () => {
    await draw(ok(AA, read(saved(["Alpha one.", "Alpha two.", "Alpha three."], []))), ok(BB, read(saved(["Beta one."], []))));
    for (const el of document.querySelectorAll("[data-testid*=':line']")) {
      const lane = el.getAttribute("data-lane");
      expect(el.getAttribute("data-testid")?.startsWith(`${lane}:`)).toBe(true);
      expect(el.textContent).toContain(lane === "AA" ? "Alpha" : "Beta");
      expect(el.textContent).not.toContain(lane === "AA" ? "Beta" : "Alpha");
    }
  });
  it("the same priority in both companies is drawn once with both chips", async () => {
    await draw(ok(AA, read(saved([], ["Renew lease"]))), ok(BB, read(saved([], ["renew  lease"]))));
    expect(screen.getAllByTestId("AA:p1")).toHaveLength(1);
    expect(screen.queryByTestId("BB:p1")).toBeNull();
    expect(within(screen.getByTestId("AA:p1")).getAllByTestId("company-chip").map((c) => c.textContent)).toEqual(["Alpha Co", "Beta Co"]);
  });
  it("a priority both companies have shows no reason beside the two chips; a priority of one company shows its own", async () => {
    await draw(ok(AA, read(saved(["Alpha one."], ["Renew lease", "Call bank"]))), ok(BB, read(saved(["Beta one."], ["renew  LEASE"]))));
    const both = screen.getByTestId("AA:p1");
    expect(within(both).getAllByTestId("company-chip").map((c) => c.textContent)).toEqual(["Alpha Co", "Beta Co"]);
    expect(both.textContent).not.toContain("Due Friday");
    expect(screen.getByTestId("AA:p2").textContent).toContain("Due Friday");
  });
  it("status of a company's part: the summary time, the Partial badge and its own stale line, inside that company's part only", async () => {
    await draw(ok(AA, read(saved(["Alpha one."], [], { status: "partial", preparedAt: "2026-11-10T12:00:00Z" }))), ok(BB, read(saved(["Beta one."], []))));
    const [a, b] = screen.getAllByTestId("group-summary-part");
    expect(within(a as HTMLElement).getByTestId("group-summary-status").textContent).toMatch(/^Summary at .*Partial$/);
    expect(within(a as HTMLElement).getByTestId("stale-data-line").textContent).toMatch(/^Alpha Co: This summary was prepared /);
    expect(within(b as HTMLElement).queryByTestId("stale-data-line")).toBeNull();
    expect(within(b as HTMLElement).getByTestId("group-summary-status").textContent).not.toContain("Partial");
  });
  it("no summary yet for one company: the other's part, and 'No summary yet for {Company}.' with its Home link", async () => {
    await draw(ok(AA, read(saved(["Alpha one."], []))), ok(BB, read(null)));
    expect(screen.getByText("No summary yet for Beta Co.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open Beta Co Home/ }).getAttribute("href")).toBe("/BB");
    expect(screen.getByTestId("group-summary-across").textContent).toBe("From Alpha Co");
  });
  it("every attempt failed, a newer failure after a good one, and a mail read failure", async () => {
    await draw(ok(AA, read({ ...saved([], []), status: "failed" })), ok(BB, read(saved(["Beta one."], [], { lastFailedAt: "2026-11-12T12:30:00Z" }))), Promise.resolve<LaneResult<BriefingRead>>({ laneId: "CC", laneName: "Gamma Co", state: "unavailable" }));
    expect(screen.getByText("Alpha Co: the summary could not be prepared.")).toBeTruthy();
    expect(screen.getByText(/A newer attempt at .* could not be prepared/)).toBeTruthy();
    expect(document.body.textContent).toContain("Gamma Co: could not be loaded. Reload in a minute.");
  });
  it("a company without the mail view is absent and unnamed; with none included the card is not drawn", async () => {
    await draw(ok(AA, read(saved(["Alpha one."], []))), ok(BB, read(saved(["Beta secret."], ["Beta priority"]), { mail: { access: false } })));
    expect(document.body.textContent).not.toMatch(/Beta/);
    cleanup();
    const { container } = await draw(ok(BB, read(null, { mail: { access: false } })), Promise.resolve<LaneResult<BriefingRead>>({ ...AA, state: "no_access" }));
    expect(container.innerHTML).toBe("");
  });
  it("summary text is drawn as text: markup and links in it are not made into elements", async () => {
    await draw(ok(AA, read(saved(["<a href='https://evil.example'>click</a> [x](https://evil.example)."], ["<img src=x onerror=alert(1)>"]))));
    expect(document.querySelectorAll("a[href*='evil'], img, script")).toHaveLength(0);
    expect(document.body.textContent).toContain("<a href='https://evil.example'>click</a>");
  });
});
