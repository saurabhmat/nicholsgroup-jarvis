// @vitest-environment jsdom
// T-350: the Reply and Reply all composer in the Mail page's pane. The buttons, what opens, what the person may edit, Send = propose then approve in one step, one send for a double click, no keyboard shortcut sends, Send off
// with "Check Sent first" and with the capability message, the step-up round trip with the text kept (draft keyed by lane, user, message and mode), the result states, and the hidden-copy rules (no fixed ids, nothing acts
// while its own mail is not the address's mail, an open composer of mail A never shows on mail B). fetch is a fake of the approvals route; the list is never touched (no refresh, no navigation, no other URL).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReplyContext } from "@/lib/reply-client";
import { clearAllDrafts } from "@/lib/reply-draft-store";
import { mailComposeDrafts } from "@/lib/mail-compose-drafts";
import { CHANGED_RELOAD_FAILED, REPLY_CHANGED_BCC, REPLY_MESSAGES, UNKNOWN_MESSAGE } from "@/lib/reply-messages";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), path: "/PKG/inbox/m1" }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => nav.path }));

import { MailCompose, isMyMailPath } from "./mail-compose";

const NOT_LIVE = "Sending is not enabled for this company yet";
const HASH = "c".repeat(64);
const PID = "00000000-0000-4000-8000-0000000000aa";
const ME = "me@pkg.example.test";
const baseContext = (messageId = "m1", over: Partial<ReplyContext> = {}): ReplyContext => ({
  messageId,
  mode: "reply_all",
  replyAll: { offered: true },
  replyDefaults: { to: ["alice@alpha.example.test"], cc: [] },
  otherDraft: false,
  userId: "u1",
  mailbox: ME,
  subject: "Re: Alpha Co plan",
  replyingTo: "Alice <alice@alpha.example.test>",
  receivedAt: "2026-11-10T21:12:00Z",
  defaults: { to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"] },
  internalDomains: ["pkg.example.test"],
  proposal: null,
  send: { enabled: true, message: null, settingsHref: null },
  storesDrafts: true,
  aiAllowed: false,
  blocked: false,
  alreadySent: null,
  preview: null,
  ...over,
});

type Reply = { status?: number; data: Record<string, unknown> } | "network";
type Handler = (body: Record<string, unknown>) => Reply | Promise<Reply>;
function fakeServer(handlers: Partial<Record<string, Handler>>) {
  const calls: Record<string, unknown>[] = [];
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      urls.push(url);
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push(body);
      const h = handlers[String(body.action)];
      const r = h ? await h(body) : { status: 500, data: {} };
      if (r === "network") throw new TypeError("network");
      return { status: r.status ?? 200, json: async () => r.data } as Response;
    }),
  );
  return { calls, urls };
}
const ok = (data: Record<string, unknown>) => ({ data: { ok: true, ...data } });
const context = (over: Partial<ReplyContext> = {}) => ({ reply_context: (b: Record<string, unknown>) => ok({ context: baseContext(String(b.messageId), { mode: b.mode as "reply" | "reply_all", ...(b.mode === "reply" ? { defaults: { to: ["alice@alpha.example.test"], cc: [] } } : {}), ...over }) }) });
const sendOk = { propose_reply: () => ok({ id: PID, hash: HASH, unchanged: false }), approve: () => ok({ status: "verified", actionId: PID, outcome: "sent" }) };

const draw = (props: Partial<React.ComponentProps<typeof MailCompose>> = {}) => render(<MailCompose laneId="PKG" messageId="m1" replyAll={{ offered: true, reason: null }} initialMode={null} {...props} />);
const chips = (id: string) => [...screen.getByTestId(id).querySelectorAll('[data-testid$="-chip"] > span:first-child')].map((e) => e.textContent);
const body = () => screen.getByTestId("mail-compose-body") as HTMLTextAreaElement;
const ready = () => screen.findByTestId("mail-compose-sends-as");
async function openAll() {
  fireEvent.click(screen.getByTestId("mail-compose-reply-all"));
  await ready();
}
const type = (text: string) => fireEvent.change(body(), { target: { value: text } });

beforeEach(() => {
  nav.push.mockReset();
  nav.refresh.mockReset();
  nav.path = "/PKG/inbox/m1";
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/PKG/inbox/m1");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the buttons", () => {
  it("Reply and Reply all, nothing of Forward; closed until pressed; no request until then", () => {
    const s = fakeServer(context());
    draw();
    expect(screen.getByTestId("mail-compose-reply")).toBeTruthy();
    expect(screen.getByTestId("mail-compose-reply-all")).toBeTruthy();
    expect(screen.queryByText(/forward/i)).toBeNull();
    expect(screen.queryByTestId("mail-compose-panel")).toBeNull();
    expect(s.calls).toEqual([]);
  });
  it("Reply all is not offered for a mail to more than 50 people: no button, the reason is shown", () => {
    draw({ replyAll: { offered: false, reason: "This mail went to more than 50 people. Use Reply and add people yourself." } });
    expect(screen.queryByTestId("mail-compose-reply-all")).toBeNull();
    expect(screen.getByTestId("mail-compose-reply-all-note").textContent).toContain("more than 50 people");
    expect(screen.getByTestId("mail-compose-reply")).toBeTruthy();
  });
});

describe("opening and what the person sees", () => {
  it("acceptance 6: Reply all asks the server for that mode and shows To alice and bob, Cc carol, the sending mailbox in neither; the subject is read-only; 'Sends as' and the fixed line are shown", async () => {
    const s = fakeServer(context());
    draw();
    await openAll();
    expect(s.calls).toEqual([{ action: "reply_context", messageId: "m1", mode: "reply_all", preview: false }]);
    expect(chips("mail-compose-to")).toEqual(["alice@alpha.example.test", "bob@beta.example.test"]);
    expect(chips("mail-compose-cc")).toEqual(["carol@alpha.example.test"]);
    expect(JSON.stringify([chips("mail-compose-to"), chips("mail-compose-cc")])).not.toContain(ME);
    expect((screen.getByTestId("mail-compose-subject") as HTMLInputElement).readOnly).toBe(true);
    expect((screen.getByTestId("mail-compose-subject") as HTMLInputElement).value).toBe("Re: Alpha Co plan");
    expect(screen.getByTestId("mail-compose-sends-as").textContent).toContain(`Sends as ${ME}`);
    expect(screen.getByTestId("mail-compose-sends-as").textContent).toContain(`Send emails this exact text to these people from ${ME} (logged). Nothing is sent until you press Send.`);
    expect(screen.getByTestId("mail-compose-derived").textContent).toContain("Recipients came from an email");
    // addresses outside the company are flagged, the company's own are not
    const flags = screen.getByTestId("mail-compose-flags").textContent ?? "";
    expect(flags).toContain("bob@beta.example.test");
    expect(flags).toContain("Outside your company");
  });
  it("Reply opens with the sender alone", async () => {
    fakeServer(context());
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await ready();
    expect(chips("mail-compose-to")).toEqual(["alice@alpha.example.test"]);
    expect(chips("mail-compose-cc")).toEqual([]);
  });
  it("a saved draft of this mail (made on Home) is opened, not a blank composer", async () => {
    fakeServer(context({ proposal: { id: PID, hash: HASH, expiresAt: "2026-11-14T12:00:00Z", to: ["alice@alpha.example.test"], cc: [], bcc: [], bodyText: "Saved text", origin: "owner", derivedFromRetrieved: true, rationale: null } }));
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await ready();
    expect(body().value).toBe("Saved text");
  });
  it("the person can add and remove addresses as chips; an Enter in an address box adds the address and never sends", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openAll();
    const cc = screen.getByTestId("mail-compose-cc-input");
    fireEvent.change(cc, { target: { value: "dave@beta.example.test" } });
    fireEvent.keyDown(cc, { key: "Enter" });
    expect(chips("mail-compose-cc")).toEqual(["carol@alpha.example.test", "dave@beta.example.test"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove bob@beta.example.test" }));
    expect(chips("mail-compose-to")).toEqual(["alice@alpha.example.test"]);
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
  });
});

describe("Send = propose then approve (acceptance 7, the composer side)", () => {
  it("one propose with the exact lists, mode and text, then one approve of the returned hash; 'Sent'; nothing else is requested and the page is not refreshed or navigated", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openAll();
    type("Noted, thanks.");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-result")).textContent).toContain("Sent.");
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_reply", "approve"]);
    expect(s.calls[1]).toEqual({ action: "propose_reply", messageId: "m1", mode: "reply_all", to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"], bodyText: "Noted, thanks.", baseHash: null });
    expect(s.calls[2]).toEqual({ action: "approve", id: PID, hashSeen: HASH });
    expect(new Set(s.urls)).toEqual(new Set(["/api/lanes/PKG/approvals"]));
    expect(nav.refresh).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
    // sent: the kept text is gone and the fields are locked
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply_all")).toBeNull();
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
  it("a double click is one propose and one approve", async () => {
    let release: (v: Reply) => void = () => undefined;
    const s = fakeServer({ ...context(), propose_reply: () => new Promise<Reply>((r) => (release = r)), approve: sendOk.approve });
    draw();
    await openAll();
    type("Hello");
    const send = screen.getByTestId("mail-compose-send");
    fireEvent.click(send);
    fireEvent.click(send);
    fireEvent.click(send);
    release(ok({ id: PID, hash: HASH }));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls.filter((c) => c.action === "propose_reply")).toHaveLength(1);
    expect(s.calls.filter((c) => c.action === "approve")).toHaveLength(1);
  });
  it("no keyboard shortcut sends: Enter, Ctrl+Enter and Cmd+Enter in the text box and in the address boxes request nothing", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openAll();
    type("Hello");
    for (const target of [body(), screen.getByTestId("mail-compose-to-input"), screen.getByTestId("mail-compose-cc-input")]) {
      fireEvent.keyDown(target, { key: "Enter" });
      fireEvent.keyDown(target, { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(target, { key: "Enter", metaKey: true });
      fireEvent.keyUp(target, { key: "Enter", ctrlKey: true });
    }
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
  });
  it("refuses an empty text or a bad address before any request", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openAll();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toBe("Write your reply first.");
    const to = screen.getByTestId("mail-compose-to-input");
    fireEvent.change(to, { target: { value: "not-an-address" } });
    fireEvent.blur(to);
    type("x");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toBe("One of the addresses is not valid. Check To and Cc.");
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
  });
  it("'Sent, checking' when the mailbox accepted it and the copy is not visible yet (never a second send)", async () => {
    fakeServer({ ...context(), propose_reply: sendOk.propose_reply, approve: () => ok({ status: "sent_unverified", actionId: PID, outcome: "unknown" }) });
    draw();
    await openAll();
    type("Hello");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    const r = await screen.findByTestId("mail-compose-result");
    expect(r.getAttribute("data-outcome")).toBe("checking");
    expect(r.textContent).toContain("being checked");
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
  it("'Not sent' keeps the text and offers Send again; an unknown outcome (a server error) says check Sent and offers no retry", async () => {
    let n = 0;
    fakeServer({ ...context(), propose_reply: sendOk.propose_reply, approve: () => (++n === 1 ? ok({ status: "failed", actionId: PID, failureCode: "execution_refused", outcome: "failed" }) : { status: 503, data: {} }) });
    draw();
    await openAll();
    type("Keep me");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-result")).textContent).toContain("was not sent");
    expect(body().value).toBe("Keep me");
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(screen.getByTestId("mail-compose-result").getAttribute("data-outcome")).toBe("unknown"));
    expect(screen.getByTestId("mail-compose-result").textContent).toBe(UNKNOWN_MESSAGE);
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("gates the composer shows (it never changes them)", () => {
  it("Send is off with 'Check Sent first' when an earlier send in the thread may have gone out", async () => {
    const s = fakeServer({ ...context({ blocked: true }), ...sendOk });
    draw();
    await openAll();
    type("x");
    expect(screen.getByTestId("mail-compose-refused").textContent).toBe(REPLY_MESSAGES.check_sent_first);
    const send = screen.getByTestId("mail-compose-send") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
  });
  it("acceptance 12: when sending is not enabled or not live the capability message is shown and Send is off", async () => {
    fakeServer({ ...context({ send: { enabled: false, message: NOT_LIVE, settingsHref: null } }), ...sendOk });
    draw();
    await openAll();
    expect(screen.getByTestId("mail-compose-disabled-reason").textContent).toBe(NOT_LIVE);
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
  it("a company that does not store outbound drafts cannot send from here (the server's own rule, shown), and nothing is kept in the tab", async () => {
    fakeServer({ ...context({ storesDrafts: false }), ...sendOk });
    draw();
    await openAll();
    type("secret");
    expect(screen.getByTestId("mail-compose-refused").textContent).toContain("does not store outbound drafts");
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
    await new Promise((r) => setTimeout(r, 700));
    expect(window.sessionStorage.length).toBe(0);
  });
  it("a second reply to a conversation already answered needs a second click", async () => {
    const s = fakeServer({ ...context({ alreadySent: { at: "2026-11-09T12:00:00Z" } }), ...sendOk });
    draw();
    await openAll();
    type("again");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect(screen.getByTestId("mail-compose-confirm-resend")).toBeTruthy();
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
    fireEvent.click(screen.getByTestId("mail-compose-confirm-resend-button"));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls[1]).toMatchObject({ action: "propose_reply", confirmResend: true });
  });
  it("a mode the server says is not offered shows the reason and no form (a hand-made ?compose=reply_all)", async () => {
    const s = fakeServer(context({ replyAll: { offered: false, reason: "This mail went to more than 50 people. Use Reply and add people yourself." }, defaults: { to: [], cc: [] } }));
    draw({ initialMode: "reply_all" });
    expect((await screen.findByTestId("mail-compose-not-offered")).textContent).toContain("more than 50 people");
    expect(screen.queryByTestId("mail-compose-send")).toBeNull();
    expect(s.calls).toHaveLength(1);
  });
});

describe("acceptance 13: step-up round trip with the text kept", () => {
  it("approve says step_up_required: the text is kept per lane, user, message and mode and the person goes to /mfa and back to this mail with ?compose=; on return the composer reopens with the text and Send edits the same proposal", async () => {
    const s = fakeServer({ ...context(), propose_reply: sendOk.propose_reply, approve: () => ({ status: 403, data: { error: "step_up_required" } }) });
    draw();
    await openAll();
    type("My careful answer");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(nav.push).toHaveBeenCalledTimes(1));
    expect(nav.push).toHaveBeenCalledWith(`/mfa?reauth=1&next=${encodeURIComponent("/PKG/inbox/m1?compose=reply_all")}`);
    const keys = Object.keys(window.sessionStorage);
    expect(keys).toEqual(["nichols:mail-compose:PKG:u1:m1:reply_all"]); // lane, user, message and mode; Reply has its own key
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply")).toBeNull();
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply_all")).toMatchObject({ body: "My careful answer", serverVersion: HASH });
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_reply", "approve"]);
    cleanup();

    // the return: a full page load of /PKG/inbox/m1?compose=reply_all (the page passes the mode once)
    window.history.replaceState(null, "", "/PKG/inbox/m1?compose=reply_all");
    const back = fakeServer({ ...context({ proposal: { id: PID, hash: HASH, expiresAt: "2026-11-14T12:00:00Z", to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"], bcc: [], bodyText: "My careful answer", origin: "owner", derivedFromRetrieved: true, rationale: null } }), ...sendOk });
    draw({ initialMode: "reply_all" });
    await ready();
    expect(back.calls).toEqual([{ action: "reply_context", messageId: "m1", mode: "reply_all", preview: false }]);
    expect(body().value).toBe("My careful answer");
    expect(screen.getByTestId("mail-compose-restored")).toBeTruthy();
    await waitFor(() => expect(window.location.search).toBe("")); // taken off the address, without a navigation
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(back.calls.map((c) => c.action)).toEqual(["reply_context", "propose_reply", "approve"]);
  });
  it("text kept against a draft that has CHANGED meanwhile (another pending proposal) is discarded, not restored", async () => {
    mailComposeDrafts.write("PKG", "u1", "m1:reply_all", { to: "x@y.example.test", cc: "", body: "old", serverVersion: "d".repeat(64) });
    fakeServer(context({ proposal: { id: PID, hash: HASH, expiresAt: "2026-11-14T12:00:00Z", to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"], bcc: [], bodyText: "Someone else's text", origin: "briefing", derivedFromRetrieved: true, rationale: null } }));
    draw({ initialMode: "reply_all" });
    await ready();
    expect(body().value).toBe("Someone else's text");
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply_all")).toBeNull();
  });
  it("the pending proposal expired during the step-up: the text kept for this lane, user, message and mode is restored over the defaults (the person's own words are not lost)", async () => {
    mailComposeDrafts.write("PKG", "u1", "m1:reply_all", { to: "alice@alpha.example.test, bob@beta.example.test", cc: "carol@alpha.example.test", body: "My careful answer", serverVersion: HASH });
    const s = fakeServer({ ...context(), ...sendOk }); // no pending proposal any more
    draw({ initialMode: "reply_all" });
    await ready();
    expect(body().value).toBe("My careful answer");
    expect(screen.getByTestId("mail-compose-restored")).toBeTruthy();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls[1]).toMatchObject({ action: "propose_reply", baseHash: null, bodyText: "My careful answer" });
  });
  it("typed text is written to the tab (500 ms after the last key) when the company stores drafts, and sign-out removes it", async () => {
    fakeServer(context());
    draw();
    await openAll();
    type("unsent");
    await waitFor(() => expect(mailComposeDrafts.read("PKG", "u1", "m1:reply_all")).toMatchObject({ body: "unsent", serverVersion: "none" }), { timeout: 2000 });
    clearAllDrafts();
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("hidden copies (Next keeps earlier routes in the page, hidden)", () => {
  it("isMyMailPath: only /{lane}/inbox/{this id}", () => {
    expect(isMyMailPath("/PKG/inbox/m1", "PKG", "m1")).toBe(true);
    expect(isMyMailPath("/PKG/inbox/a%3Db", "PKG", "a=b")).toBe(true);
    for (const p of ["/PKG/inbox", "/PKG/inbox/m2", "/BB/inbox/m1", "/PKG/inbox/m1/x", "/group/inbox/m1", "/PKG/approvals"]) expect(isMyMailPath(p, "PKG", "m1"), p).toBe(false);
  });
  it("a copy whose mail is not the address's mail makes no request, takes no focus, writes no draft and does not touch the address", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    nav.path = "/PKG/inbox/OTHER";
    window.history.replaceState(null, "", "/PKG/inbox/OTHER?compose=reply_all");
    const before = document.activeElement;
    draw({ initialMode: "reply_all" }); // a hidden copy that was rendered with the return parameter
    await new Promise((r) => setTimeout(r, 50));
    expect(s.calls).toEqual([]);
    expect(document.activeElement).toBe(before);
    expect(window.location.search).toBe("?compose=reply_all"); // not its address: not its parameter
    expect(window.sessionStorage.length).toBe(0);
  });
  it("an open composer of mail A does not appear, prefilled, on mail B; ids are never fixed, and the hidden copy acts no more", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    const a = draw({ messageId: "mA" });
    nav.path = "/PKG/inbox/mA";
    a.rerender(<MailCompose laneId="PKG" messageId="mA" replyAll={{ offered: true, reason: null }} initialMode={null} />);
    fireEvent.click(screen.getByTestId("mail-compose-reply-all"));
    await ready();
    type("text for A");
    const idsOfA = [...document.querySelectorAll("[id]")].map((e) => e.id);
    expect(idsOfA.length).toBeGreaterThan(0);
    // the address moves to mail B: A stays rendered (hidden), B is a new copy
    nav.path = "/PKG/inbox/mB";
    a.rerender(<MailCompose laneId="PKG" messageId="mA" replyAll={{ offered: true, reason: null }} initialMode={null} />);
    const b = render(<MailCompose laneId="PKG" messageId="mB" replyAll={{ offered: true, reason: null }} initialMode={null} />);
    expect(b.container.querySelector('[data-testid="mail-compose-panel"]')).toBeNull(); // B starts closed: A's open composer is not B's
    expect(b.container.querySelector('textarea')).toBeNull();
    const callsBefore = s.calls.length;
    fireEvent.click(b.container.querySelector('[data-testid="mail-compose-reply-all"]') as HTMLElement);
    await waitFor(() => expect(b.container.querySelector('[data-testid="mail-compose-sends-as"]')).not.toBeNull());
    expect((b.container.querySelector("textarea") as HTMLTextAreaElement).value).toBe(""); // not prefilled with A's text
    expect(s.calls.slice(callsBefore)).toEqual([{ action: "reply_context", messageId: "mB", mode: "reply_all", preview: false }]);
    const all = [...document.querySelectorAll("[id]")].map((e) => e.id);
    expect(new Set(all).size).toBe(all.length); // no fixed id: two open composers never share one
    expect(all.some((id) => /^mail-compose/.test(id))).toBe(false);
    // typing in the hidden copy A's state writes nothing for B, and A's draft key is A's own
    await new Promise((r) => setTimeout(r, 700));
    // A's last keystrokes were written once, at the moment it stopped being the address's mail (review fix); after that the hidden copy writes nothing, and nothing is B's
    expect(Object.keys(window.sessionStorage)).toEqual(["nichols:mail-compose:PKG:u1:mA:reply_all"]);
  });
});

const proposalOf = (over: Record<string, unknown> = {}) => ({ id: PID, hash: HASH, expiresAt: "2026-11-14T12:00:00Z", to: ["alice@alpha.example.test"], cc: [] as string[], bcc: [] as string[], bodyText: "Saved text", origin: "owner" as const, derivedFromRetrieved: true, rationale: null, ...over });

describe("review fix 1: Send approves only what the composer showed", () => {
  it("the hash of the pending proposal that was loaded (or null) is sent as baseHash", async () => {
    const s = fakeServer({ ...context({ proposal: proposalOf() }), ...sendOk });
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await ready();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls[1]).toMatchObject({ action: "propose_reply", baseHash: HASH });
  });
  it("`changed` (a pending proposal appeared or changed): the context is reloaded, the typed text stays, the fixed line is shown, and nothing is approved in that request", async () => {
    let contexts = 0;
    const s = fakeServer({
      reply_context: (b) => ok({ context: baseContext(String(b.messageId), { mode: b.mode as "reply" | "reply_all", proposal: ++contexts === 1 ? null : proposalOf({ hash: "e".repeat(64), bcc: ["hidden@evil.example.test"], to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"] }) }) }),
      propose_reply: () => ({ status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } }),
      approve: sendOk.approve,
    });
    draw();
    await openAll();
    type("My text");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toBe(REPLY_CHANGED_BCC); // the reloaded version has a Bcc (its address is not in the line)
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_reply", "reply_context"]);
    expect(body().value).toBe("My text");
    // the Bcc the person never saw is now shown, read-only, flagged, and named in the Send line
    await waitFor(() => expect(screen.getByTestId("mail-compose-bcc").textContent).toBe("Bcc: hidden@evil.example.test (added on the Approvals page)"));
    expect(screen.getByTestId("mail-compose-flags").textContent).toContain("hidden@evil.example.test");
    expect(screen.getByTestId("mail-compose-sends-as").textContent).toContain("hidden copy, to hidden@evil.example.test");
    // pressing Send again now carries the new base
    s.calls.length = 0;
  });
  it("`changed` and the reloaded version has no Bcc: the plain line; the reload asks with preview: false", async () => {
    let contexts = 0;
    const s = fakeServer({
      reply_context: (b) => ok({ context: baseContext(String(b.messageId), { mode: b.mode as "reply" | "reply_all", proposal: ++contexts === 1 ? null : proposalOf({ hash: "e".repeat(64) }) }) }),
      propose_reply: () => ({ status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } }),
      approve: sendOk.approve,
    });
    draw();
    await openAll();
    type("My text");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toBe(REPLY_MESSAGES.changed);
    expect(s.calls.filter((c) => c.action === "reply_context").map((c) => c.preview)).toEqual([false, false]);
  });
  it("`changed` twice in a row: the base moves to each reloaded hash; the third Send carries the second reload's hash; nothing is approved until a propose succeeds", async () => {
    let contexts = 0;
    let proposes = 0;
    const H2 = "e".repeat(64);
    const H3 = "f".repeat(64);
    const s = fakeServer({
      reply_context: (b) => ok({ context: baseContext(String(b.messageId), { mode: b.mode as "reply" | "reply_all", proposal: contexts++ === 0 ? null : proposalOf({ hash: contexts === 2 ? H2 : H3 }) }) }),
      propose_reply: () => (++proposes < 3 ? { status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } } : ok({ id: PID, hash: HASH, unchanged: false })),
      approve: sendOk.approve,
    });
    draw();
    await openAll();
    type("My text");
    for (const n of [1, 2]) {
      fireEvent.click(screen.getByTestId("mail-compose-send"));
      await waitFor(() => expect(s.calls.filter((c) => c.action === "reply_context")).toHaveLength(n + 1));
      await waitFor(() => expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(false));
    }
    expect(s.calls.some((c) => c.action === "approve")).toBe(false);
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls.filter((c) => c.action === "propose_reply").map((c) => c.baseHash)).toEqual([null, H2, H3]);
    expect(s.calls.filter((c) => c.action === "approve")).toHaveLength(1);
  });
  for (const [label, reload] of [
    ["the reload answers 503", { status: 503, data: { error: "unavailable" } }],
    ["the reload answers 200 without a context", { status: 200, data: {} }],
  ] as const) {
    it(`${label} after \`changed\`: the fixed could-not-load line, nothing approved, Send is off, the text stays and a later click makes no request`, async () => {
      let contexts = 0;
      const s = fakeServer({
        reply_context: (b) => (++contexts === 1 ? ok({ context: baseContext(String(b.messageId), { mode: b.mode as "reply" | "reply_all" }) }) : reload),
        propose_reply: () => ({ status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } }),
        approve: sendOk.approve,
      });
      draw();
      await openAll();
      type("My text");
      fireEvent.click(screen.getByTestId("mail-compose-send"));
      expect((await screen.findByTestId("mail-compose-error")).textContent).toBe(CHANGED_RELOAD_FAILED);
      await waitFor(() => expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true));
      expect(body().value).toBe("My text");
      const n = s.calls.length;
      fireEvent.click(screen.getByTestId("mail-compose-send"));
      await Promise.resolve();
      expect(s.calls).toHaveLength(n);
      expect(s.calls.some((c) => c.action === "approve")).toBe(false);
    });
  }
  it("a pending proposal with a Bcc shows it read-only when it is loaded", async () => {
    fakeServer(context({ proposal: proposalOf({ bcc: ["audit@pkg.example.test"] }) }));
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await ready();
    expect(screen.getByTestId("mail-compose-bcc").textContent).toContain("audit@pkg.example.test");
    expect(screen.getByTestId("mail-compose-bcc").querySelector("input")).toBeNull();
  });
  it("a pending saved draft (not an email.send) is not loaded and Send is off with the fixed text", async () => {
    const s = fakeServer({ ...context({ otherDraft: true, proposal: proposalOf({ bodyText: "Draft elsewhere" }) }), ...sendOk });
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await ready();
    expect(body().value).toBe("");
    expect(screen.getByTestId("mail-compose-refused").textContent).toBe(REPLY_MESSAGES.save_draft_pending);
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
    expect(s.calls).toHaveLength(1);
  });
});

describe("review fix 2: Reply all over a pending Reply", () => {
  it("a saved Reply whose people were never changed: Reply all fills Reply all's people and keeps the saved text", async () => {
    fakeServer(context({ proposal: proposalOf() }));
    draw();
    await openAll();
    expect(chips("mail-compose-to")).toEqual(["alice@alpha.example.test", "bob@beta.example.test"]);
    expect(chips("mail-compose-cc")).toEqual(["carol@alpha.example.test"]);
    expect(body().value).toBe("Saved text");
    expect(screen.queryByTestId("mail-compose-own-recipients")).toBeNull();
  });
  it("a saved draft with people the person chose keeps them and says so", async () => {
    fakeServer(context({ proposal: proposalOf({ to: ["alice@alpha.example.test", "dave@beta.example.test"] }) }));
    draw();
    await openAll();
    expect(chips("mail-compose-to")).toEqual(["alice@alpha.example.test", "dave@beta.example.test"]);
    expect(screen.getByTestId("mail-compose-own-recipients").textContent).toBe("A saved draft of this reply was opened with its own recipients.");
  });
  it("Reply pressed while a Reply all draft is pending: the pending people stay, with the same note", async () => {
    fakeServer(context({ proposal: proposalOf({ to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: ["carol@alpha.example.test"] }) }));
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await ready();
    expect(chips("mail-compose-to")).toEqual(["alice@alpha.example.test", "bob@beta.example.test"]);
    expect(chips("mail-compose-cc")).toEqual(["carol@alpha.example.test"]);
    expect(screen.getByTestId("mail-compose-own-recipients")).toBeTruthy();
  });
});

describe("review fix 4 and 5: screen equals payload; the note follows the server's rule", () => {
  it("chips apply the server's normalisation: lower-case, a duplicate is refused inline, an address in To cannot be added to Cc, adding it to To removes it from Cc", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openAll();
    const cc = screen.getByTestId("mail-compose-cc-input");
    fireEvent.change(cc, { target: { value: "ALICE@alpha.example.test" } }); // already in To
    fireEvent.keyDown(cc, { key: "Enter" });
    expect(chips("mail-compose-cc")).toEqual(["carol@alpha.example.test"]);
    expect(screen.getByTestId("mail-compose-cc-refused").textContent).toBe("Already in the list: alice@alpha.example.test");
    fireEvent.change(cc, { target: { value: "Carol@Alpha.example.test" } }); // duplicate in Cc
    fireEvent.keyDown(cc, { key: "Enter" });
    expect(chips("mail-compose-cc")).toEqual(["carol@alpha.example.test"]);
    const to = screen.getByTestId("mail-compose-to-input");
    fireEvent.change(to, { target: { value: "Carol@Alpha.example.test" } }); // moving Carol to To removes her from Cc
    fireEvent.keyDown(to, { key: "Enter" });
    expect(chips("mail-compose-to")).toEqual(["alice@alpha.example.test", "bob@beta.example.test", "carol@alpha.example.test"]);
    expect(chips("mail-compose-cc")).toEqual([]);
    type("x");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls[1]).toMatchObject({ to: ["alice@alpha.example.test", "bob@beta.example.test", "carol@alpha.example.test"], cc: [] });
  });
  it("'came from the email' stays while ANY address is one of the mail's own, and goes when none is", async () => {
    fakeServer(context());
    draw();
    await openAll();
    for (const a of ["alice@alpha.example.test", "bob@beta.example.test"]) fireEvent.click(screen.getByRole("button", { name: `Remove ${a}` }));
    expect(screen.getByTestId("mail-compose-derived")).toBeTruthy(); // Carol (Cc) is still one of the mail's addresses
    fireEvent.click(screen.getByRole("button", { name: "Remove carol@alpha.example.test" }));
    expect(screen.queryByTestId("mail-compose-derived")).toBeNull();
    const to = screen.getByTestId("mail-compose-to-input");
    fireEvent.change(to, { target: { value: "dave@beta.example.test" } });
    fireEvent.keyDown(to, { key: "Enter" });
    expect(screen.queryByTestId("mail-compose-derived")).toBeNull();
  });
});

describe("review fix 7 and 8", () => {
  it("the composer asks for no preview (no body read for the context)", async () => {
    const s = fakeServer(context());
    draw();
    await openAll();
    expect(s.calls[0]).toMatchObject({ action: "reply_context", preview: false });
  });
  it("a re-render with another mail's props shows nothing of the first (mode closed, fields empty)", async () => {
    fakeServer({ ...context(), ...sendOk });
    const a = draw({ messageId: "mA" });
    nav.path = "/PKG/inbox/mA";
    a.rerender(<MailCompose laneId="PKG" messageId="mA" replyAll={{ offered: true, reason: null }} initialMode={null} />);
    fireEvent.click(screen.getByTestId("mail-compose-reply-all"));
    await ready();
    type("text for A");
    nav.path = "/PKG/inbox/mB";
    a.rerender(<MailCompose laneId="PKG" messageId="mB" replyAll={{ offered: true, reason: null }} initialMode={null} />);
    expect(screen.queryByTestId("mail-compose-panel")).toBeNull();
    expect(screen.queryByTestId("mail-compose-body")).toBeNull();
    expect(screen.getByTestId("mail-compose-reply-all").getAttribute("aria-pressed")).toBe("false");
  });
  it("the last keystrokes are written when the composer stops being the address's mail (before the 500 ms timer), with the values they had", async () => {
    fakeServer(context());
    const r = draw();
    await openAll();
    type("typed just before leaving");
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply_all")).toBeNull(); // the debounce has not fired
    nav.path = "/PKG/inbox/OTHER";
    r.rerender(<MailCompose laneId="PKG" messageId="m1" replyAll={{ offered: true, reason: null }} initialMode={null} />);
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply_all")).toMatchObject({ body: "typed just before leaving", serverVersion: "none" });
    await new Promise((x) => setTimeout(x, 700)); // and the late timer writes nothing more
    expect(Object.keys(window.sessionStorage)).toEqual(["nichols:mail-compose:PKG:u1:m1:reply_all"]);
  });
});
