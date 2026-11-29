// @vitest-environment jsdom
// T-310 (spec 9.6, 16 test 13): each company's own saved summary on the group Home: read-only, no controls, no run, one card per company. Synthetic names only.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { SavedBriefingView } from "@/lib/briefing";
import type { BriefingRead, LaneResult } from "@/lib/group-home";
import { GroupSummary } from "./group-home-summary";

afterEach(cleanup);
const NOW = new Date("2026-11-12T13:00:00Z");
const AA = { laneId: "AA", laneName: "Alpha Co" };
const BB = { laneId: "BB", laneName: "Beta Co" };
const saved = (line: string, status: SavedBriefingView["status"] = "ready"): SavedBriefingView => ({
  id: "b", status, trigger: "manual", preparedAt: "2026-11-12T12:00:00Z", windowFrom: "2026-11-11T12:00:00Z", windowTo: "2026-11-12T12:00:00Z", lastFailedAt: null, lastRunAt: null, refs: [],
  content: { lines: [line], attention: [], deadlines: [{ text: "Send the plan", due: "2026-11-14", ref: null }], priorities: [{ text: "Confirm renewal", reason: "Due Friday", refs: [] }], replies: [{ ref: "r", status: "ready", context: "", text: "Draft reply text", proposalId: null }], moreReplies: [], notes: [] },
});
const read = (s: SavedBriefingView | null, over: Partial<BriefingRead> = {}): BriefingRead => ({ brief: { coverage: [] } as unknown as BriefingRead["brief"], saved: s, mail: { access: true, attention: [], more: 0, fresh: [], stillWaiting: [], money: [], mailboxOf: {} }, calendar: { access: false }, mailShown: true, calendarShown: true, isAdmin: true, ...over });
const ok = (c: { laneId: string; laneName: string }, r: BriefingRead): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state: "ok", value: r });
const st = (c: { laneId: string; laneName: string }, state: "unavailable" | "hidden" | "no_access"): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...c, state });
const companies = [AA, BB];

describe("GroupSummary", () => {
  it("a card titled '{Company} summary' with that company's own saved summary, and no control of any kind", async () => {
    render(
      <>
        {await GroupSummary({ result: ok(AA, read(saved("Alpha's own words."))), companies, now: NOW })}
        {await GroupSummary({ result: ok(BB, read(saved("Beta's own words."))), companies, now: NOW })}
      </>,
    );
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Alpha Co summary", "Beta Co summary"]);
    const cards = screen.getAllByTestId("group-summary");
    expect(within(cards[0] as HTMLElement).getByTestId("briefing").textContent).toBe("Alpha's own words.");
    expect(within(cards[1] as HTMLElement).getByTestId("briefing").textContent).toBe("Beta's own words.");
    expect(within(cards[0] as HTMLElement).queryByText(/Beta/)).toBeNull(); // no text of one company in the other's card
    expect(screen.queryByText(/Regenerate|Updating summary|Run/)).toBeNull();
    expect(document.querySelectorAll("button, form, input, textarea")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Draft reply text"); // reply drafts and deadlines stay on the company's own Home
    expect(document.body.textContent).not.toContain("Send the plan");
  });
  it("heading ids are unique per company (several cards on one page)", async () => {
    render(
      <>
        {await GroupSummary({ result: ok(AA, read(saved("a"))), companies, now: NOW })}
        {await GroupSummary({ result: ok(BB, read(saved("b"))), companies, now: NOW })}
      </>,
    );
    const ids = [...document.querySelectorAll("section[aria-labelledby]")].map((s) => s.getAttribute("aria-labelledby"));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(document.getElementById(id as string)).not.toBeNull();
  });
  it("no summary yet: 'No summary yet for {Company}.' and a link to that company's own Home", async () => {
    render(await GroupSummary({ result: ok(AA, read(null)), companies, now: NOW }));
    expect(screen.getByText("No summary yet for Alpha Co.")).toBeTruthy();
    const link = screen.getByRole("link", { name: /Open Alpha Co Home/ });
    expect(link.getAttribute("href")).toBe("/AA");
  });
  it("the company's own failure state: a failed attempt says so in that card, not in another", async () => {
    render(await GroupSummary({ result: ok(AA, read(saved("x", "failed"))), companies, now: NOW }));
    expect(screen.getByTestId("ai-briefing").textContent).toMatch(/Last attempt/);
  });
  it("a company where the person has NO mail view (the module list still says mail: it reads as 'everything' for most roles) gets no card and no line (spec 13.2 test 2)", async () => {
    const { container } = render(await GroupSummary({ result: ok(BB, read(null, { mail: { access: false } })), companies, now: NOW }));
    expect(container.innerHTML).toBe("");
    expect(document.body.textContent).not.toMatch(/Beta Co|No summary yet/);
  });
  it("a mail PARTIAL outage is that company's 'could not be loaded' card, never 'No summary yet'", async () => {
    render(await GroupSummary({ result: ok(AA, read(null, { mail: { access: false, unavailable: true } })), companies, now: NOW }));
    expect(screen.getByTestId("group-summary-unavailable").textContent).toContain("Alpha Co: could not be loaded. Reload in a minute.");
    expect(screen.queryByText(/No summary yet/)).toBeNull();
  });
  it("a whole-read failure draws the card only for a company that shows mail, or when nothing is known", async () => {
    const down = (shown?: { mail: boolean; calendar: boolean }): Promise<LaneResult<BriefingRead>> => Promise.resolve({ ...AA, state: "unavailable", ...(shown ? { shown } : {}) });
    expect((await render(await GroupSummary({ result: down({ mail: true, calendar: false }), companies, now: NOW })).findAllByTestId("group-summary-unavailable")).length).toBe(1);
    cleanup();
    expect(render(await GroupSummary({ result: down({ mail: false, calendar: true }), companies, now: NOW })).container.innerHTML).toBe("");
    cleanup();
    expect((await render(await GroupSummary({ result: down(), companies, now: NOW })).findAllByTestId("group-summary-unavailable")).length).toBe(1);
  });
  it("one company unavailable: its own card says so by name; hidden, refused or mail-hidden companies draw nothing", async () => {
    render(await GroupSummary({ result: st(AA, "unavailable"), companies, now: NOW }));
    expect(screen.getByTestId("group-summary-unavailable").textContent).toContain("Alpha Co: could not be loaded. Reload in a minute.");
    cleanup();
    for (const r of [st(AA, "hidden"), st(AA, "no_access"), ok(AA, read(saved("x"), { mailShown: false }))]) {
      const { container } = render(await GroupSummary({ result: r, companies, now: NOW }));
      expect(container.innerHTML).toBe("");
    }
  });
  it("model text is plain text, never markup", async () => {
    render(await GroupSummary({ result: ok(AA, read(saved("<img src=x onerror=alert(1)>"))), companies, now: NOW }));
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByTestId("briefing").textContent).toBe("<img src=x onerror=alert(1)>");
  });
  it("the summary is folded natively (a details element), so it works without JavaScript", async () => {
    render(await GroupSummary({ result: ok(AA, read(saved("a"))), companies, now: NOW }));
    expect(document.querySelector("details > summary h2")?.textContent).toBe("Alpha Co summary");
  });
});
