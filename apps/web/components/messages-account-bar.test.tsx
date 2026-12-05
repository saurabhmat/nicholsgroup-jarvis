// @vitest-environment jsdom
// T-364: Teams' account control: choosing an account narrows the chat list AT ONCE in the browser (no navigation), the choice is written to the address with history.replaceState, read back and validated against the
// person's own accounts (an unknown value is ignored), and an account with no chats says so. Synthetic data only.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testAddress = vi.hoisted(() => ({ useTestSearchParams: (): URLSearchParams => { throw new Error("not set"); } }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: push, push }), usePathname: () => "/PKG/messages", useSearchParams: () => testAddress.useTestSearchParams() }));

import { ChatListLive } from "./messages-live";
import { MessagesAccountControl } from "./messages-account-bar";
import { MessagesScope } from "./messages-scope";
import { AddressContext, useTestSearchParams } from "../tests/support/address";
testAddress.useTestSearchParams = useTestSearchParams;
import { accountOf } from "@/lib/messages-account";
import { encodeChatKey } from "@/lib/teams-chat-key";
import type { ChatRowView } from "@/lib/teams-chats";

const A = "00000000-0000-4000-8000-0000000000c1";
const B = "00000000-0000-4000-8000-0000000000c2";
const C = "00000000-0000-4000-8000-0000000000c3";
const K1 = encodeChatKey("19:one111@thread.v2");
const K2 = encodeChatKey("19:two222@thread.v2");
const K3 = encodeChatKey("19:three333@thread.v2");
const row = (conn: string, key: string, title: string): ChatRowView => ({ key, conn, account: conn === A ? "alpha.example.test" : "beta.example.test", accountName: conn === A ? "ann@alpha.example.test" : "ann@beta.example.test", at: "2026-11-23T14:00:00.000Z", ord: 0, title, preview: "p", time: "9:00 AM", unread: false, external: false });
const ACCOUNTS = [{ connectionId: A, label: "alpha.example.test", account: "ann@alpha.example.test" }, { connectionId: B, label: "beta.example.test", account: "ann@beta.example.test" }];
const titles = () => screen.queryAllByTestId("chat-row").map((r) => r.textContent ?? "");

function Page({ address = "", rows = [row(A, K1, "Alpha chat"), row(B, K2, "Beta chat"), row(A, K3, "Alpha two")], more = null as string | null }) {
  return (
    <AddressContext.Provider value={address}>
      <MessagesScope laneId="PKG" chatConns={[A, B]} accountIds={[A, B]}>
        <MessagesAccountControl accounts={ACCOUNTS} />
        <ChatListLive laneId="PKG" initialRows={rows} moreCursor={more} />
      </MessagesScope>
    </AddressContext.Provider>
  );
}

beforeEach(() => window.history.replaceState(null, "", "/PKG/messages"));
afterEach(cleanup);

describe("the Teams account control", () => {
  it("All and one entry per account, by domain mark, the full address as title and accessible name", () => {
    render(<Page />);
    const bar = screen.getByTestId("messages-accounts");
    expect(within(bar).getAllByTestId("messages-account-choice").map((b) => b.textContent)).toEqual(["All", "alpha.example.test", "beta.example.test"]);
    expect(within(bar).getByRole("button", { name: "Account ann@beta.example.test" }).getAttribute("title")).toBe("ann@beta.example.test");
    expect(titles()).toHaveLength(3);
  });

  it("choosing an account hides the other accounts' rows at once, writes the address (no navigation), and All brings them back", () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Account ann@alpha.example.test" }));
    expect(titles().join("|")).toContain("Alpha chat");
    expect(titles()).toHaveLength(2);
    expect(titles().join("|")).not.toContain("Beta chat");
    expect(screen.getByRole("button", { name: "Account ann@alpha.example.test" }).getAttribute("aria-pressed")).toBe("true");
    expect(window.location.search).toBe(`?account=${A}`);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId("messages-accounts")).getByRole("button", { name: "All" }));
    expect(titles()).toHaveLength(3);
    expect(window.location.search).toBe("");
  });

  it("an account with no chats: 'No chats for this account yet.'", () => {
    render(<Page rows={[row(A, K1, "Alpha chat")]} />);
    fireEvent.click(screen.getByRole("button", { name: "Account ann@beta.example.test" }));
    expect(screen.getByText("No chats for this account yet.")).toBeTruthy();
  });

  it("a reload keeps it: the address names an account of the person; an unknown, malformed or foreign value is ignored", () => {
    render(<Page address={`account=${B}`} />);
    expect(titles()).toEqual([expect.stringContaining("Beta chat")]);
    cleanup();
    render(<Page address={`account=${C}`} />);
    expect(titles()).toHaveLength(3);
    cleanup();
    render(<Page address="account=not-an-id" />);
    expect(titles()).toHaveLength(3);
    expect(accountOf(A, [A, B])).toBe(A);
    expect(accountOf(A.toUpperCase(), [A, B])).toBe(A.toUpperCase() === A ? A : null);
    expect(accountOf(["x"], [A])).toBeNull();
    expect(accountOf(C, [A, B])).toBeNull();
    expect(accountOf(null, [A])).toBeNull();
  });

  it("the choice survives a navigation that builds an address without it (a chat click)", () => {
    const { rerender } = render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Account ann@beta.example.test" }));
    window.history.replaceState(null, "", "/PKG/messages?chat=x"); // what a navigation does to the address
    rerender(<Page address={`conn=${B}&chat=${K2}`} />);
    expect(window.location.search).toContain(`account=${B}`);
    expect(titles()).toHaveLength(1);
  });

  it("'More chats' rows obey the choice", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ rows: [row(A, K1, "Alpha later"), row(B, K2, "Beta later")], moreCursor: null }), { status: 200 })));
    render(<Page more="cur" />);
    fireEvent.click(screen.getByRole("button", { name: "Account ann@alpha.example.test" }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("more-chats"));
    });
    expect(titles().join("|")).toContain("Alpha later");
    expect(titles().join("|")).not.toContain("Beta later");
    vi.unstubAllGlobals();
  });

  it("nothing of a chat is stored in the browser", () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Account ann@alpha.example.test" }));
    expect(set).not.toHaveBeenCalled();
  });
});
