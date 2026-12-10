// @vitest-environment jsdom
// T-401: the open mail of the group Messages page (a copy of group-inbox-reader.test.tsx for app/group/messages/@reader/...). The lane in the address is only a name: a non-member never reaches the gate or the read part (spies); a member gets exactly its own code and the id; the list's query on the pane
// address is rebuilt from accepted values. Fakes only; Alpha Co, Beta Co.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const seen = vi.hoisted(() => ({ gate: vi.fn(), read: vi.fn(), loadGroup: vi.fn(), slot: vi.fn(), offer: vi.fn() }));
const GROUP = { name: "Sample Group", members: [{ laneId: "AA", name: "Alpha Co" }, { laneId: "BB", name: "Beta Co" }], lanes: [], userId: "u1" };

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/lib/group-page", () => ({ loadGroup: () => seen.loadGroup() }));
// Server components are async; here they are plain recorders (the page's own tree is what is under test): they note their props and the test awaits the promises they were given.
vi.mock("@/components/module-gate", () => ({ ModuleGate: (p: { module: string; params: Promise<{ laneId: string }>; children: ReactNode }) => (seen.gate(p.module, p.params), <>{p.children}</>) }));
vi.mock("@/components/mail-read", () => ({ MailRead: (p: unknown) => (seen.read(p), <span data-testid="read" />) }));
// T-374: the company's own slot is a recorder here (its own tests are message-page-compose.test.tsx); `seen.offer` stands for `composeOffer`, which the real slot calls: it must never be called for a non-member.
// The mode reader is the real one's rule (a hand-made value is none).
vi.mock("@/components/compose-slot", () => ({
  ComposeSlot: (p: { laneId: string; msg: unknown; initialMode: string | null; mailBase?: string }) => (seen.slot(p), seen.offer(p.laneId), <button data-testid="slot">Reply</button>),
  composeModeOf: (q: Record<string, unknown>) => (q.compose === "reply" || q.compose === "reply_all" || q.compose === "forward" ? q.compose : null),
}));
vi.mock("@/components/inbox-settled", () => ({ MailSettled: () => <i data-testid="settled" /> }));

import Page from "../app/group/messages/@reader/[laneId]/[messageId]/page";

beforeEach(() => {
  seen.gate.mockClear();
  seen.read.mockClear();
  seen.slot.mockClear();
  seen.offer.mockClear();
  seen.loadGroup.mockReset().mockResolvedValue(GROUP);
});
afterEach(cleanup);

const open = async (laneId: string, messageId = "m1", search: Record<string, string | string[] | undefined> = {}) => {
  const tree = await Page({ params: Promise.resolve({ laneId, messageId }), searchParams: Promise.resolve(search) });
  return render(<>{tree}</>);
};

type ReadProps = { params: Promise<{ laneId: string; messageId: string }>; searchParams: Promise<unknown>; hrefs: (a: { lane: string; messageId: string; search: unknown }) => { listHref: string; selfHref: string }; actions: (a: { laneId: string; msg: unknown; search: unknown }) => ReactNode };
const readProps = () => seen.read.mock.calls[0]?.[0] as ReadProps;
const hrefsOf = async () => {
  const p = readProps();
  return p.hrefs({ lane: "x", messageId: (await p.params).messageId, search: await p.searchParams });
};

describe("group Messages reader page (T-401, a copy of the Mail reader with the Messages addresses)", () => {
  it("checks the group first, in front of everything", async () => {
    seen.loadGroup.mockRejectedValueOnce(new Error("redirect"));
    await expect(open("AA")).rejects.toThrow("redirect");
    expect(seen.gate).not.toHaveBeenCalled();
    expect(seen.read).not.toHaveBeenCalled();
  });

  it.each(["ZZ", "aa", "AA ", "AA/../BB", "%41A", "", "AAA", "<b>"])("a lane that is not a member (%j): not found, and neither the gate nor the read part is called", async (laneId) => {
    await expect(open(laneId)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(seen.gate).not.toHaveBeenCalled();
    expect(seen.read).not.toHaveBeenCalled();
  });

  it("a member: the gate (comms) and the read part receive exactly that member's code and the id; the settle marker rides along", async () => {
    await open("BB", "msg-9");
    expect(seen.gate).toHaveBeenCalledTimes(1);
    expect(seen.gate.mock.calls[0]?.[0]).toBe("comms");
    expect(await (seen.gate.mock.calls[0]?.[1] as Promise<unknown>)).toEqual({ laneId: "BB" });
    expect(seen.read).toHaveBeenCalledTimes(1);
    expect(await readProps().params).toEqual({ laneId: "BB", messageId: "msg-9" });
    expect(screen.getByTestId("settled")).toBeTruthy();
  });

  it("the list's query on the pane address is rebuilt: hostile values, arrays and a cursor key of a non-member are dropped", async () => {
    await open("AA", "m1", { filter: "unread", company: "AA", mailbox: "11111111-1111-4111-8111-111111111111", "c.AA": "end", "c.ZZ": "end", compose: "reply", pictures: "1", evil: ["x", "y"] });
    const h = await hrefsOf();
    expect(h.listHref).toBe("/group/messages?filter=unread&company=AA&mailbox=11111111-1111-4111-8111-111111111111&c.AA=end");
    expect(h.selfHref).toBe("/group/messages/AA/m1?filter=unread&company=AA&mailbox=11111111-1111-4111-8111-111111111111&c.AA=end");
    seen.read.mockClear();
    cleanup();
    await open("AA", "m1", { filter: ["unread"], company: "ZZ", "c.AA": "<x>", view: "bogus" });
    expect((await hrefsOf()).listHref).toBe("/group/messages");
  });

  it("the addresses use the member's own code, never the address string", async () => {
    await open("AA", "a b");
    expect((await hrefsOf()).selfHref).toBe("/group/messages/AA/a%20b");
  });

  it("the actions are the company's own slot, given the member's code, the proven mail, the compose mode of the address and the group address to come back to; the company page is one quieter link", async () => {
    await open("AA");
    const msg = { meta: { messageId: "m 1" } };
    render(<>{readProps().actions({ laneId: "AA", msg, search: { compose: "forward" } })}</>);
    expect(seen.slot).toHaveBeenCalledTimes(1);
    expect(seen.slot.mock.calls[0]?.[0]).toEqual({ laneId: "AA", msg, initialMode: "forward", mailBase: "/group/messages/AA" });
    expect(screen.getByTestId("slot")).toBeTruthy();
    const link = screen.getByTestId("mail-open-in-company");
    expect(link.textContent).toBe("Open in Alpha Co");
    expect(link.getAttribute("href")).toBe("/AA/inbox/m%201");
  });

  it("a hand-made compose value is no mode; the code in the slot is the member's, not the address string", async () => {
    await open("BB", "m1", { compose: "delete" });
    render(<>{readProps().actions({ laneId: "ignored", msg: { meta: { messageId: "m1" } }, search: { compose: "delete" } })}</>);
    expect(seen.slot.mock.calls[0]?.[0]).toMatchObject({ laneId: "BB", initialMode: null, mailBase: "/group/messages/BB" });
  });

  it("a non-member: not found, the slot and the offer are never reached", async () => {
    await expect(open("ZZ")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(seen.slot).not.toHaveBeenCalled();
    expect(seen.offer).not.toHaveBeenCalled();
  });
});
