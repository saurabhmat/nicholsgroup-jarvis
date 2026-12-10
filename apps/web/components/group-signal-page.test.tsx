// @vitest-environment jsdom
// T-396 (docs/specs/signal.md 9.2): the group Messages page draws the person's own Signal conversations of every member company, merged by time, each row with its company's name; a click opens the company's own
// page at that conversation; the placeholder stays when no company has Signal; a company whose bridge cannot be reached has one line. Synthetic data only.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GROUP_SIGNAL_TEXT, GroupSignal } from "./group-signal-page";
import { SIGNAL_PAGE_TEXT } from "@/lib/signal-texts-text";
import type { LaneResult, SignalRead } from "@/lib/group-home";

afterEach(cleanup);
const ID = (n: number) => `00000000-0000-4000-8000-00000000039${n}`;
const row = (id: string, title: string, at: string, over: Partial<SignalRead["rows"][number]> = {}) => ({ id, group: false, title, at, time: "9:50 AM", unread: false, preview: "hello", ...over });
const ok = (laneId: string, laneName: string, rows: SignalRead["rows"], unreachable = false): Promise<LaneResult<SignalRead>> => Promise.resolve({ laneId, laneName, state: "ok", value: { rows, unreachable } });
const other = (laneId: string, laneName: string, state: "hidden" | "no_access" | "unavailable"): Promise<LaneResult<SignalRead>> => Promise.resolve({ laneId, laneName, state } as LaneResult<SignalRead>);
const draw = async (results: Promise<LaneResult<SignalRead>>[]) => render(await GroupSignal({ results }));

describe("the group Messages page (Signal)", () => {
  it("no company has Signal: the group placeholder is kept", async () => {
    await draw([other("AA", "Alpha Co", "hidden"), other("BB", "Beta Co", "no_access")]);
    expect(screen.getByText("Messages are not set up yet")).toBeTruthy();
    expect(screen.queryByTestId("group-signal")).toBeNull();
  });

  it("merges the person's own conversations by time, each row with its company's name, and a click opens that company's page at that conversation", async () => {
    await draw([ok("AA", "Alpha Co", [row(ID(1), "Ann Example", "2026-12-09T14:00:00.000Z", { unread: true }), row(ID(2), "", "2026-12-07T10:00:00.000Z")]), ok("BB", "Beta Co", [row(ID(3), "Team Chat", "2026-12-08T12:00:00.000Z", { group: true })]), other("CC", "Gamma Co", "hidden")]);
    const rows = screen.getAllByTestId("group-signal-row");
    expect(rows.map((r) => r.getAttribute("href"))).toEqual([`/AA/texts?conv=${ID(1)}`, `/BB/texts?conv=${ID(3)}`, `/AA/texts?conv=${ID(2)}`]);
    expect(rows.map((r) => within(r).getByTestId("signal-company-chip").textContent)).toEqual(["Alpha Co", "Beta Co", "Alpha Co"]);
    expect(rows[2]?.textContent).toContain("Unknown contact");
    expect(within(rows[0] as HTMLElement).getByTestId("group-signal-unread")).toBeTruthy();
    expect(screen.queryByText("Gamma Co")).toBeNull(); // silent
    expect(document.querySelectorAll("textarea, input, form").length).toBe(0); // no composer on the group page (D-126 item 3)
  });

  it("a company with a bridge that cannot be reached has one line; its kept conversations are still listed", async () => {
    await draw([ok("AA", "Alpha Co", [row(ID(1), "Ann Example", "2026-12-09T14:00:00.000Z")], true)]);
    expect(screen.getByTestId("group-lane-notice").textContent).toContain("Alpha Co");
    expect(screen.getByTestId("group-lane-notice").textContent).toContain("The Signal bridge cannot be reached for this company.");
    expect(screen.getAllByTestId("group-signal-row").length).toBe(1);
  });

  it("a company that could not be read says so with a link to its own page, and does not hide another company's rows", async () => {
    await draw([other("AA", "Alpha Co", "unavailable"), ok("BB", "Beta Co", [row(ID(3), "Team Chat", "2026-12-08T12:00:00.000Z")])]);
    const note = screen.getByTestId("group-lane-notice");
    expect(note.textContent).toContain("Signal could not be reached. Reload in a minute.");
    expect(within(note).getByRole("link").getAttribute("href")).toBe("/AA/texts");
    expect(screen.getAllByTestId("group-signal-row").length).toBe(1);
  });

  it("two companies with the same name are told apart by their codes", async () => {
    await draw([ok("AA", "Same Co", [row(ID(1), "Ann", "2026-12-09T14:00:00.000Z")]), ok("BB", "Same Co", [row(ID(2), "Bob", "2026-12-08T14:00:00.000Z")])]);
    expect(screen.getAllByTestId("signal-company-chip").map((c) => c.textContent)).toEqual(["Same Co (AA)", "Same Co (BB)"]);
  });

  it("a linked company with no conversation yet says so, and titles are plain text (no link is made from them)", async () => {
    await draw([ok("AA", "Alpha Co", [])]);
    expect(screen.getByText("No Signal conversations yet.")).toBeTruthy();
    cleanup();
    await draw([ok("AA", "Alpha Co", [row(ID(1), "<a href=https://evil.example.test>x</a>", "2026-12-09T14:00:00.000Z", { preview: "javascript:alert(1)" })])]);
    for (const a of Array.from(document.querySelectorAll("a"))) expect(a.getAttribute("href")).toMatch(/^\/AA\/texts\?conv=/);
    expect(document.querySelectorAll("img, script").length).toBe(0);
  });
});

describe("the group page's own sentences", () => {
  it("agree with the company page's words where they say the same thing", () => {
    expect(GROUP_SIGNAL_TEXT.unknownContact).toBe(SIGNAL_PAGE_TEXT.unknownContact);
    expect(GROUP_SIGNAL_TEXT.unknownGroup).toBe(SIGNAL_PAGE_TEXT.unknownGroup);
    expect(GROUP_SIGNAL_TEXT.unread).toBe(SIGNAL_PAGE_TEXT.unreadDot);
  });
});
