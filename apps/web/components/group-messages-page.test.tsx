// @vitest-environment jsdom
// T-315 (docs/specs/group-view.md 11.4, 9.8, 16 test 26): the group Messages list rendered with synthetic chats in two companies. Alpha Co and Beta Co only.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { GroupMessages } from "./group-messages-page";
import type { GroupChatRow, LaneResult, MessagesRead } from "@/lib/group-home";

vi.mock("next/link", () => ({ default: ({ href, children, prefetch, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => <a href={href} data-prefetch={String(prefetch)} {...rest}>{children}</a> }));
afterEach(cleanup);

const CA = "11111111-1111-4111-8111-111111111111";
const CB = "22222222-2222-4222-8222-222222222222";
const chat = (key: string, at: string | null, over: Partial<GroupChatRow> = {}): GroupChatRow => ({ key, conn: CA, account: "alpha.example.test", accountName: "pat@alpha.example.test", at, ord: 0, title: `Chat ${key}`, preview: `preview ${key}`, time: "9:00 AM", external: false, ...over });
const chats = (rows: GroupChatRow[], extra: Partial<Extract<MessagesRead, { kind: "chats" }>> = {}): MessagesRead => ({ kind: "chats", rows, notes: [], more: false, ...extra });
const ok = (laneId: string, laneName: string, value: MessagesRead): Promise<LaneResult<MessagesRead>> => Promise.resolve({ laneId, laneName, state: "ok", value });
const st = (laneId: string, laneName: string, s: "unavailable" | "hidden" | "no_access"): Promise<LaneResult<MessagesRead>> => Promise.resolve({ laneId, laneName, state: s });
const T = (h: number) => `2026-11-12T${String(h).padStart(2, "0")}:00:00.000Z`;

async function draw(results: Promise<LaneResult<MessagesRead>>[]) {
  return render(await GroupMessages({ results }));
}
const rowsOf = () => screen.queryAllByTestId("group-chat-row");
const text = (e: Element) => (e.textContent ?? "").replace(/\s+/g, " ").trim();

describe("group Messages (test 26)", () => {
  it("one merged list, newest first, each row with its company chip and its account label; a row opens that company's own Messages page with its own connection and chat ids", async () => {
    await draw([
      ok("AA", "Alpha Co", chats([chat("a1", T(10)), chat("a2", T(8))])),
      ok("BB", "Beta Co", chats([chat("b1", T(12), { conn: CB, account: "beta.example.test", accountName: "lee@beta.example.test" }), chat("b2", T(9), { conn: CB, account: "beta.example.test", accountName: "lee@beta.example.test" })])),
    ]);
    const rows = rowsOf();
    expect(rows.map((r) => [r.getAttribute("data-lane"), r.getAttribute("href")])).toEqual([
      ["BB", `/BB/messages?conn=${CB}&chat=b1`],
      ["AA", `/AA/messages?conn=${CA}&chat=a1`],
      ["BB", `/BB/messages?conn=${CB}&chat=b2`],
      ["AA", `/AA/messages?conn=${CA}&chat=a2`],
    ]);
    expect(text(within(rows[0] as HTMLElement).getByTestId("chat-company-chip"))).toBe("Beta Co");
    expect(text(within(rows[0] as HTMLElement).getByTestId("chat-account"))).toBe("beta.example.test");
    expect(text(within(rows[1] as HTMLElement).getByTestId("chat-company-chip"))).toBe("Alpha Co");
    expect(text(within(rows[1] as HTMLElement).getByTestId("chat-account"))).toBe("alpha.example.test");
    expect(rows[0]?.textContent).toContain("Chat b1");
    expect(rows[0]?.textContent).toContain("preview b1");
  });

  it("F2: a chat row's link is not prefetched (opening a chat reads it live from Microsoft; a list must not)", async () => {
    await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10)), chat("a2", T(8))])), ok("BB", "Beta Co", chats([]))]);
    expect(rowsOf().map((r) => r.getAttribute("data-prefetch"))).toEqual(["false", "false"]);
  });

  it("no unread dot, no send box, no form, no button, no script: a read-only list of links", async () => {
    const { container } = await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10))])), ok("BB", "Beta Co", chats([]))]);
    expect(container.querySelector('[data-testid="unread-dot"]')).toBeNull();
    expect(container.querySelectorAll("form, button, textarea, input, script")).toHaveLength(0);
    expect(container.textContent).not.toMatch(/unread/i);
    for (const a of container.querySelectorAll("a")) expect(a.getAttribute("href") ?? "").toMatch(/^\/(AA|BB)\/messages/);
  });

  it("chat names and previews are untrusted: markup is drawn as text", async () => {
    const { container } = await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10), { title: "<b>bold</b>", preview: "<img src=x onerror=alert(1)>" })])), ok("BB", "Beta Co", chats([]))]);
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("per-company states link to THAT company's Messages page, and the other company's chats stay", async () => {
    await draw([ok("AA", "Alpha Co", { kind: "not_connected" }), ok("BB", "Beta Co", chats([chat("b1", T(9), { conn: CB })]))]);
    const notice = screen.getAllByTestId("group-lane-notice");
    expect(notice.map(text)).toEqual(["Alpha Co: Teams is not connected. Sign in to Teams in Messages"]);
    expect(notice[0]?.querySelector("a")?.getAttribute("href")).toBe("/AA/messages");
    expect(rowsOf()).toHaveLength(1);
    cleanup();
    for (const [value, expected] of [
      [{ kind: "reconnect" }, "Alpha Co: Your Teams sign-in expired. Reconnect in Messages"],
      [{ kind: "paused" }, "Alpha Co: Teams is paused for this company. Open its Messages"],
      [{ kind: "no_chats" }, "Alpha Co: Chats are not available for your Teams account. Open its Messages"],
      [{ kind: "unavailable" }, "Alpha Co: Teams could not be reached. Reload in a minute. Open its Messages"],
    ] as const) {
      await draw([ok("AA", "Alpha Co", value), ok("BB", "Beta Co", chats([chat("b1", T(9), { conn: CB })]))]);
      expect(screen.getAllByTestId("group-lane-notice").map(text)).toEqual([expected]);
      expect(screen.getAllByTestId("group-lane-notice")[0]?.querySelector("a")?.getAttribute("href")).toBe("/AA/messages");
      expect(rowsOf()).toHaveLength(1);
      cleanup();
    }
  });

  it("a read that threw (per-company failure) is that company's line; the other company's chats are complete, and its error is never in the other's rows", async () => {
    await draw([st("AA", "Alpha Co", "unavailable"), ok("BB", "Beta Co", chats([chat("b1", T(9), { conn: CB })]))]);
    expect(screen.getAllByTestId("group-lane-notice").map(text)).toEqual(["Alpha Co: Teams could not be reached. Reload in a minute. Open its Messages"]);
    expect(rowsOf().map((r) => r.getAttribute("data-lane"))).toEqual(["BB"]);
    expect(text(rowsOf()[0] as HTMLElement)).not.toContain("Alpha");
  });

  it("an account that did not answer, and more chats than shown, are lines of that company", async () => {
    await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10))], { notes: [{ label: "alpha.example.test", kind: "reconnect" }, { label: "other.example.test", kind: "busy" }], more: true })), ok("BB", "Beta Co", chats([]))]);
    expect(screen.getAllByTestId("group-lane-notice").map(text)).toEqual([
      "Alpha Co: alpha.example.test: your Teams sign-in expired. Reconnect in Messages",
      "Alpha Co: other.example.test: Teams is busy. Try again in a minute. Open its Messages",
      "Alpha Co: There are more chats than are shown here. Open its Messages",
    ]);
  });

  it("a company that hides Messages or refused is absent and unnamed; all absent is one plain empty state; connected with no chats says so", async () => {
    await draw([st("AA", "Alpha Co", "hidden"), ok("BB", "Beta Co", chats([chat("b1", T(9), { conn: CB })]))]);
    expect(screen.queryByText(/Alpha Co/)).toBeNull();
    expect(screen.queryAllByTestId("group-lane-notice")).toHaveLength(0);
    cleanup();
    await draw([st("AA", "Alpha Co", "hidden"), st("BB", "Beta Co", "no_access")]);
    expect(screen.getByText("No messages to show")).toBeTruthy();
    expect(screen.queryByText(/Alpha Co|Beta Co/)).toBeNull();
    cleanup();
    await draw([ok("AA", "Alpha Co", chats([])), ok("BB", "Beta Co", chats([]))]);
    expect(screen.getByText("No chats yet")).toBeTruthy();
  });

  it("a row of a company is never drawn under another company's chip, and two companies with the same name get the code", async () => {
    await draw([ok("AA", "Same Co", chats([chat("a1", T(10))])), ok("BB", "Same Co", chats([chat("b1", T(9), { conn: CB })]))]);
    expect(rowsOf().map((r) => text(within(r).getByTestId("chat-company-chip")))).toEqual(["Same Co (AA)", "Same Co (BB)"]);
  });
});
