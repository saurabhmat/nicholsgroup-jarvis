// @vitest-environment jsdom
// T-315 (docs/specs/group-view.md 11.4, 9.8, 16 test 26): the group Messages list rendered with synthetic chats in two companies. Alpha Co and Beta Co only.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { GroupMessages } from "./group-messages-page";
import type { GroupChatRow, LaneResult, MessagesRead } from "@/lib/group-home";

// T-375: the pane's parts are the company's own and have their own tests (components/chat-side-pane.test.tsx); here they are recorders, so what this page decides (which chat opens, for which company, with which addresses) is what is seen.
const pane = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
vi.mock("./chat-side-pane", () => ({
  MessagesPaneFrame: ({ openConn, left, pane: right }: { openConn: string | null; left: ReactNode; pane: ReactNode }) => (
    <div data-testid="frame" data-open-conn={openConn ?? ""}>
      {left}
      <div data-testid="pane">{right}</div>
    </div>
  ),
  MessagesPane: (p: Record<string, unknown>) => (pane.props.push(p), <div data-testid="pane-open" />),
  MessagesPaneEmpty: () => <div data-testid="pane-empty" />,
}));

vi.mock("next/link", () => ({ default: ({ href, children, prefetch, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => <a href={href} data-prefetch={String(prefetch)} {...rest}>{children}</a> }));
afterEach(() => {
  cleanup();
  pane.props.length = 0;
});

const CA = "11111111-1111-4111-8111-111111111111";
const CB = "22222222-2222-4222-8222-222222222222";
const chat = (key: string, at: string | null, over: Partial<GroupChatRow> = {}): GroupChatRow => ({ key, conn: CA, account: "alpha.example.test", accountName: "pat@alpha.example.test", at, ord: 0, title: `Chat ${key}`, preview: `preview ${key}`, time: "9:00 AM", external: false, ...over });
const chats = (rows: GroupChatRow[], extra: Partial<Extract<MessagesRead, { kind: "chats" }>> = {}): MessagesRead => ({ kind: "chats", rows, notes: [], more: false, ...extra });
const ok = (laneId: string, laneName: string, value: MessagesRead): Promise<LaneResult<MessagesRead>> => Promise.resolve({ laneId, laneName, state: "ok", value });
const st = (laneId: string, laneName: string, s: "unavailable" | "hidden" | "no_access"): Promise<LaneResult<MessagesRead>> => Promise.resolve({ laneId, laneName, state: s });
const T = (h: number) => `2026-11-12T${String(h).padStart(2, "0")}:00:00.000Z`;

async function draw(results: Promise<LaneResult<MessagesRead>>[], query: Record<string, string | string[] | undefined> = {}) {
  return render(await GroupMessages({ results, query }));
}
const rowsOf = () => screen.queryAllByTestId("group-chat-row");
const text = (e: Element) => (e.textContent ?? "").replace(/\s+/g, " ").trim();

describe("group Messages (test 26)", () => {
  it("one merged list, newest first, each row with its company chip and its account label; a row opens the chat in the pane on this page, with its own connection and chat ids", async () => {
    await draw([
      ok("AA", "Alpha Co", chats([chat("a1", T(10)), chat("a2", T(8))])),
      ok("BB", "Beta Co", chats([chat("b1", T(12), { conn: CB, account: "beta.example.test", accountName: "lee@beta.example.test" }), chat("b2", T(9), { conn: CB, account: "beta.example.test", accountName: "lee@beta.example.test" })])),
    ]);
    const rows = rowsOf();
    expect(rows.map((r) => [r.getAttribute("data-lane"), r.getAttribute("href")])).toEqual([
      ["BB", `/group/messages?conn=${CB}&chat=b1`],
      ["AA", `/group/messages?conn=${CA}&chat=a1`],
      ["BB", `/group/messages?conn=${CB}&chat=b2`],
      ["AA", `/group/messages?conn=${CA}&chat=a2`],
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

  it("the list itself has no unread dot, no form, no button, no script: links only", async () => {
    const { container } = await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10))])), ok("BB", "Beta Co", chats([chat("b1", T(9), { conn: CB })]))]);
    expect(container.querySelector('[data-testid="unread-dot"]')).toBeNull();
    expect(container.querySelectorAll("form, button, textarea, input, script")).toHaveLength(0);
    expect(container.textContent).not.toMatch(/unread/i);
    for (const a of container.querySelectorAll("a")) expect(a.getAttribute("href") ?? "").toMatch(/^\/group\/messages/);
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
    expect(notice.map(text)).toEqual(["Alpha Co: Teams is not connected. Sign in to Teams"]);
    expect(notice[0]?.querySelector("a")?.getAttribute("href")).toBe("/AA/messages");
    expect(rowsOf()).toHaveLength(1);
    cleanup();
    for (const [value, expected] of [
      [{ kind: "reconnect" }, "Alpha Co: Your Teams sign-in expired. Reconnect in Teams"],
      [{ kind: "paused" }, "Alpha Co: Teams is paused for this company. Open its Teams"],
      [{ kind: "no_chats" }, "Alpha Co: Chats are not available for your Teams account. Open its Teams"],
      [{ kind: "not_set_up" }, "Alpha Co: Teams is not set up for this company yet. Open its Teams"],
      [chats([]), "Alpha Co: No chats in this company's Teams account yet. Open its Teams"],
      [{ kind: "unavailable" }, "Alpha Co: Teams could not be reached. Reload in a minute. Open its Teams"],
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
    expect(screen.getAllByTestId("group-lane-notice").map(text)).toEqual(["Alpha Co: Teams could not be reached. Reload in a minute. Open its Teams"]);
    expect(rowsOf().map((r) => r.getAttribute("data-lane"))).toEqual(["BB"]);
    expect(text(rowsOf()[0] as HTMLElement)).not.toContain("Alpha");
  });

  it("an account that did not answer, and more chats than shown, are lines of that company", async () => {
    await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10))], { notes: [{ label: "alpha.example.test", kind: "reconnect" }, { label: "other.example.test", kind: "busy" }], more: true })), ok("BB", "Beta Co", chats([]))]);
    expect(screen.getAllByTestId("group-lane-notice").map(text)).toEqual([
      "Alpha Co: alpha.example.test: your Teams sign-in expired. Reconnect in Teams",
      "Alpha Co: other.example.test: Teams is busy. Try again in a minute. Open its Teams",
      "Alpha Co: There are more chats than are shown here. Open its Teams",
      "Beta Co: No chats in this company's Teams account yet. Open its Teams", // T-386: a connected company without chats is named, not left out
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
    expect(screen.getAllByTestId("group-lane-notice").map(text)).toEqual(["Alpha Co: No chats in this company's Teams account yet. Open its Teams", "Beta Co: No chats in this company's Teams account yet. Open its Teams"]);
  });

  it("a row of a company is never drawn under another company's chip, and two companies with the same name get the code", async () => {
    await draw([ok("AA", "Same Co", chats([chat("a1", T(10))])), ok("BB", "Same Co", chats([chat("b1", T(9), { conn: CB })]))]);
    expect(rowsOf().map((r) => text(within(r).getByTestId("chat-company-chip")))).toEqual(["Same Co (AA)", "Same Co (BB)"]);
  });
});

// T-372: the Company and Account controls.
const CA2 = "33333333-3333-4333-8333-333333333333";
const two = () => [
  ok("AA", "Alpha Co", chats([chat("a1", T(10)), chat("a2", T(8), { conn: CA2, account: "alpha2.example.test", accountName: "sam@alpha2.example.test" })])),
  ok("BB", "Beta Co", chats([chat("b1", T(12), { conn: CB, account: "beta.example.test", accountName: "lee@beta.example.test" })])),
];
const hrefs = (c: HTMLElement) => Array.from(c.querySelectorAll("a")).map((a) => a.getAttribute("href") ?? "");
const choices = (id: string) => screen.queryAllByTestId(id).map((e) => [text(e), e.getAttribute("href")]);

describe("group Messages controls (T-372)", () => {
  it("(1) two companies with chats: Company shows All and both; choosing one shows only its rows and its accounts", async () => {
    await draw(two());
    expect(choices("group-messages-company-choice")).toEqual([["Alpha Co", "/group/messages?company=AA"], ["Beta Co", "/group/messages?company=BB"]]);
    expect(rowsOf()).toHaveLength(3);
    cleanup();
    await draw(two(), { company: "AA" });
    expect(rowsOf().map((r) => r.getAttribute("data-lane"))).toEqual(["AA", "AA"]);
    expect(choices("group-messages-account-choice").map((c) => c[1])).toEqual([`/group/messages?company=AA&account=${CA}`, `/group/messages?company=AA&account=${CA2}`]);
  });

  it("(2) the Account control narrows to one account; its title and accessible name are the full address", async () => {
    await draw(two(), { account: CA2 });
    expect(rowsOf().map((r) => r.getAttribute("data-conn"))).toEqual([CA2]);
    const entry = screen.getAllByTestId("group-messages-account-choice").find((e) => e.getAttribute("data-account") === CA2) as HTMLElement;
    expect(entry.getAttribute("title")).toBe("sam@alpha2.example.test");
    expect(entry.getAttribute("aria-label")).toBe("Account sam@alpha2.example.test");
    expect(entry.getAttribute("aria-current")).toBe("page");
  });

  it("(3) an unknown company or account changes nothing and appears in no link; hostile values and arrays too", async () => {
    const { container: base } = await draw(two());
    const plain = hrefs(base);
    cleanup();
    for (const q of [{ company: "ZZ" }, { account: "99999999-9999-4999-8999-999999999999" }, { company: '"><img src=x>', account: "<script>alert(1)</script>" }, { company: ["AA", "BB"], account: [CA, CB] }, { company: "AA", account: CB }]) {
      const { container } = await draw(two(), q);
      const links = hrefs(container);
      if (!("company" in q) || q.company !== "AA") expect(rowsOf()).toHaveLength(3);
      for (const h of links) {
        expect(h).not.toMatch(/ZZ|99999999|script|img|%3C|%22/);
        if (!("company" in q) || q.company !== "AA") expect(plain).toContain(h);
      }
      cleanup();
    }
    // A company of the group that shows nothing is not a choice either.
    await draw([...two(), ok("CC", "Gamma Co", chats([]))], { company: "CC" });
    expect(rowsOf()).toHaveLength(3);
  });

  it("(4) one company with one account: no control", async () => {
    await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10))])), ok("BB", "Beta Co", chats([]))]);
    expect(screen.queryByTestId("group-messages-controls")).toBeNull();
    expect(screen.queryByTestId("group-messages-company")).toBeNull();
    expect(screen.queryByTestId("group-messages-account")).toBeNull();
  });

  it("one company with two accounts: only the Account control", async () => {
    await draw([ok("AA", "Alpha Co", chats([chat("a1", T(10)), chat("a2", T(8), { conn: CA2, account: "alpha2.example.test" })]))]);
    expect(screen.queryByTestId("group-messages-company")).toBeNull();
    expect(screen.getByTestId("group-messages-account")).toBeTruthy();
  });

  it("a chosen company shows only its own notices; the row links carry the chosen company", async () => {
    await draw([ok("AA", "Alpha Co", { kind: "not_connected" }), ok("BB", "Beta Co", chats([chat("b1", T(9), { conn: CB })])), ok("CC", "Gamma Co", chats([chat("c1", T(8), { conn: CA2 })]))], { company: "BB" });
    expect(screen.queryAllByTestId("group-lane-notice")).toHaveLength(0);
    expect(rowsOf().map((r) => r.getAttribute("href"))).toEqual([`/group/messages?company=BB&conn=${CB}&chat=b1`]);
    cleanup();
    await draw([ok("AA", "Alpha Co", { kind: "not_connected" }), ok("BB", "Beta Co", chats([chat("b1", T(9), { conn: CB })])), ok("CC", "Gamma Co", chats([chat("c1", T(8), { conn: CA2 })]))]);
    expect(screen.getAllByTestId("group-lane-notice")).toHaveLength(1);
  });
});

// T-375: the conversation on the right.
describe("group Messages: the open chat in the pane (T-375)", () => {
  const rows = () => [ok("AA", "Alpha Co", chats([chat("a1", T(10)), chat("a2", T(8), { conn: CA2, account: "alpha2.example.test" })])), ok("BB", "Beta Co", chats([chat("b1", T(12), { conn: CB, account: "beta.example.test" })]))];
  const open = async (q: Record<string, string | string[] | undefined>) => draw(rows(), q);

  it("(1) a row of the address opens that chat's pane for the ROW's company, with its own ids and the list's address as Back; the open row is marked", async () => {
    await open({ conn: CB, chat: "b1" });
    expect(pane.props).toEqual([{ laneId: "BB", laneName: "Beta Co", conn: CB, chatKey: "b1", backHref: "/group/messages" }]);
    expect(screen.getByTestId("frame").getAttribute("data-open-conn")).toBe(CB);
    expect(rowsOf().map((r) => [r.getAttribute("data-conn"), r.getAttribute("aria-current")])).toEqual([[CB, "true"], [CA, null], [CA2, null]]);
    expect(screen.queryByTestId("pane-empty")).toBeNull();
  });

  it("no chat in the address: the empty pane, no company reached, no row marked", async () => {
    await open({});
    expect(pane.props).toEqual([]);
    expect(screen.getByTestId("pane-empty")).toBeTruthy();
    expect(screen.getByTestId("frame").getAttribute("data-open-conn")).toBe("");
    expect(rowsOf().some((r) => r.getAttribute("aria-current") !== null)).toBe(false);
  });

  it.each([
    ["a connection of no row", { conn: "99999999-9999-4999-8999-999999999999", chat: "b1" }],
    ["a key of no row", { conn: CB, chat: "zzz" }],
    ["a key of another row's connection", { conn: CB, chat: "a1" }],
    ["a chat without a connection", { chat: "b1" }],
    ["a connection without a chat", { conn: CB }],
    ["a company code in the address instead", { lane: "BB", laneId: "BB", company: "ZZ", chat: "b1" }],
    ["hostile values", { conn: '"><script>x</script>', chat: "<img src=x>" }],
    ["arrays", { conn: [CB, CA], chat: ["b1", "a1"] }],
  ])("%s: nothing opens, no company is reached, and the value is in no link", async (_n, q) => {
    const { container } = await open(q);
    expect(pane.props).toEqual([]);
    expect(screen.getByTestId("pane-empty")).toBeTruthy();
    expect(screen.getByTestId("frame").getAttribute("data-open-conn")).toBe("");
    for (const h of hrefs(container)) expect(h).not.toMatch(/script|img|%3C|%22|99999999|zzz|ZZ/);
  });

  it("the key of one company's chat with the connection of another company opens nothing (the pair must be one row)", async () => {
    await open({ conn: CA, chat: "b1" });
    expect(pane.props).toEqual([]);
  });

  it("the filters ride along: a row's link keeps company and account, and Back returns to the list with them", async () => {
    await open({ company: "AA", account: CA2, conn: CA2, chat: "a2" });
    expect(rowsOf().map((r) => r.getAttribute("href"))).toEqual([`/group/messages?company=AA&account=${CA2}&conn=${CA2}&chat=a2`]);
    expect(pane.props[0]).toMatchObject({ laneId: "AA", backHref: `/group/messages?company=AA&account=${CA2}` });
  });

  it("a chat that the chosen filters hide stays open (its row was returned), and a filter that is not valid is dropped from Back", async () => {
    await open({ company: "AA", conn: CB, chat: "b1" });
    expect(pane.props[0]).toMatchObject({ laneId: "BB", backHref: "/group/messages?company=AA" });
    cleanup();
    pane.props.length = 0;
    await open({ company: "ZZ", account: "nope", conn: CB, chat: "b1" });
    expect(pane.props[0]).toMatchObject({ backHref: "/group/messages" });
  });

  it("a chat outside the rows the reads returned (older than the first page) cannot be opened by address; the Company and Account chips close the open chat", async () => {
    await open({ conn: CB, chat: "older-than-the-first-page" });
    expect(pane.props).toEqual([]);
    cleanup();
    await open({ conn: CB, chat: "b1" });
    for (const id of ["group-messages-company-choice", "group-messages-account-choice"]) for (const e of screen.queryAllByTestId(id)) expect(e.getAttribute("href"), id).not.toMatch(/conn=|chat=/);
  });

  it("with no chats anywhere there is no pane at all (the notice and empty states are as before)", async () => {
    await draw([ok("AA", "Alpha Co", { kind: "not_connected" }), ok("BB", "Beta Co", chats([]))], { conn: CB, chat: "b1" });
    expect(screen.queryByTestId("frame")).toBeNull();
    expect(pane.props).toEqual([]);
    expect(screen.getAllByTestId("group-lane-notice")).toHaveLength(2); // not connected, and (T-386) connected without chats
  });
});
