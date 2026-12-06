// @vitest-environment jsdom
// T-374 review fix: the REAL composer in the group Mail pane (`mailBase`). The step-up goes to /mfa with a `next` that is the same mail in the GROUP pane with the mode; `?compose=` is taken off the address only by the copy that is the
// address's mail; a copy whose path is another mail does nothing. An id with `=` and `+`. Fakes only; Alpha Co, example.test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReplyContext } from "@/lib/reply-client";
import { clearAllDrafts } from "@/lib/reply-draft-store";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), path: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => nav.path }));
import { MailCompose } from "./mail-compose";

const ID = "a=b+c";
const BASE = "/group/inbox/AA";
const HASH = "c".repeat(64);
const PID = "00000000-0000-4000-8000-0000000000aa";
const ctx = (messageId: string): ReplyContext => ({
  messageId, mode: "reply", replyAll: { offered: true }, replyDefaults: { to: ["alice@alpha.example.test"], cc: [] }, otherDraft: false, userId: "u1", mailbox: "me@alpha.example.test", subject: "Re: Alpha Co plan",
  replyingTo: "Alice <alice@alpha.example.test>", receivedAt: "2026-11-10T21:12:00Z", defaults: { to: ["alice@alpha.example.test"], cc: [] }, internalDomains: ["alpha.example.test"], proposal: null,
  send: { enabled: true, message: null, settingsHref: null }, storesDrafts: true, aiAllowed: false, blocked: false, alreadySent: null, preview: null,
});
function fakeServer() {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => {
    const b = JSON.parse(init.body) as Record<string, unknown>;
    calls.push(String(b.action));
    const data = b.action === "reply_context" ? { ok: true, context: ctx(String(b.messageId)) } : b.action === "propose_reply" ? { ok: true, id: PID, hash: HASH, unchanged: false } : { error: "step_up_required" };
    return { status: b.action === "approve" ? 403 : 200, json: async () => data } as Response;
  }));
  return calls;
}
const draw = (mailBase: string | undefined, initialMode: "reply" | null = null) => render(<MailCompose laneId="AA" messageId={ID} replyAll={{ offered: true, reason: null }} initialMode={initialMode} {...(mailBase ? { mailBase } : {})} />);

beforeEach(() => {
  nav.push.mockReset();
  nav.path = `${BASE}/${encodeURIComponent(ID)}`;
  window.sessionStorage.clear();
  window.history.replaceState(null, "", nav.path);
});
afterEach(() => {
  cleanup();
  clearAllDrafts();
  vi.unstubAllGlobals();
});

describe("the real composer with mailBase (group Mail pane)", () => {
  it("the step-up goes to /mfa and back to the same mail in the group pane with the mode, the id encoded", async () => {
    const calls = fakeServer();
    draw(BASE);
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await screen.findByTestId("mail-compose-sends-as");
    fireEvent.change(screen.getByTestId("mail-compose-body"), { target: { value: "My answer" } });
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(nav.push).toHaveBeenCalledTimes(1));
    expect(nav.push).toHaveBeenCalledWith(`/mfa?reauth=1&next=${encodeURIComponent("/group/inbox/AA/a%3Db%2Bc?compose=reply")}`);
    const next = new URL(String(nav.push.mock.calls[0]?.[0]), "http://x.test").searchParams.get("next");
    expect(next).toBe("/group/inbox/AA/a%3Db%2Bc?compose=reply");
    expect(calls).toEqual(["reply_context", "propose_reply", "approve"]);
  });

  it("the copy that is the address's mail takes ?compose= off the address, with no navigation", async () => {
    fakeServer();
    window.history.replaceState(null, "", `${nav.path}?compose=reply`);
    draw(BASE, "reply");
    await screen.findByTestId("mail-compose-sends-as");
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(window.location.pathname).toBe(nav.path);
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("a copy whose path is another mail (or the company's own address form) does nothing and leaves the address alone", async () => {
    const calls = fakeServer();
    for (const other of [`${BASE}/other`, `/AA/inbox/${encodeURIComponent(ID)}`, "/group/inbox/BB/a%3Db%2Bc"]) {
      nav.path = other;
      window.history.replaceState(null, "", `${other}?compose=reply`);
      const { unmount } = draw(BASE, "reply");
      await new Promise((r) => setTimeout(r, 40));
      expect(calls, other).toEqual([]);
      expect(window.location.search, other).toBe("?compose=reply");
      expect(window.sessionStorage.length, other).toBe(0);
      unmount();
    }
  });
});
