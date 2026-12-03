// @vitest-environment jsdom
// T-354: Forward in the Mail page's composer (spec 3.4.2, 3.4.5, 3.7, 3.8 acceptance 9 to 11 from the composer's side). Who gets the button, what opens (empty To and Cc, the fixed subject, "Sends as", the line about the original and
// attachments, no AI draft), Send = propose_forward then approve of the returned hash in one step with `baseHash`, one send for a double click, the fixed failure texts as "Not sent" with the text kept, an unknown outcome never retried,
// the step-up round trip back to `?compose=forward`, the draft keyed by lane, user, message and mode, and the hidden-copy rules. fetch is a fake of the approvals route; the list is never touched. Reply's own tests are in mail-compose.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReplyContext } from "@/lib/reply-client";
import { mailComposeDrafts } from "@/lib/mail-compose-drafts";
import { clearAllDrafts } from "@/lib/reply-draft-store";
import { CHANGED_RELOAD_FAILED, FORWARD_CHANGED, FORWARD_CHANGED_BCC, FORWARD_FAILED, REPLY_MESSAGES, UNKNOWN_MESSAGE } from "@/lib/reply-messages";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), path: "/PKG/inbox/m1" }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => nav.path }));

import { MailCompose } from "./mail-compose";

const HASH = "c".repeat(64);
const HASH2 = "d".repeat(64);
const PID = "00000000-0000-4000-8000-0000000000aa";
const ME = "me@pkg.example.test";
const ORIGINAL_CANARY = "ORIGINAL-MAIL-TEXT-CANARY-5d2e";
const fwdContext = (messageId = "m1", over: Partial<ReplyContext> = {}): ReplyContext => ({
  messageId,
  mode: "forward",
  replyAll: { offered: false },
  replyDefaults: { to: [], cc: [] },
  otherDraft: false,
  userId: "u1",
  mailbox: ME,
  subject: "Fwd: Quarterly numbers",
  replyingTo: "Alice Alpha <alice@alpha.example.test>",
  receivedAt: "2026-11-10T21:12:00Z",
  defaults: { to: [], cc: [] },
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push(body);
      const h = handlers[String(body.action)];
      const r = h ? await h(body) : { status: 500, data: {} };
      if (r === "network") throw new TypeError("network");
      return { status: r.status ?? 200, json: async () => r.data } as Response;
    }),
  );
  return { calls };
}
const ok = (data: Record<string, unknown>) => ({ data: { ok: true, ...data } });
const context = (over: Partial<ReplyContext> = {}) => ({ reply_context: (b: Record<string, unknown>) => ok({ context: fwdContext(String(b.messageId), over) }) });
const sendOk = { propose_forward: () => ok({ id: PID, hash: HASH, unchanged: false }), approve: () => ok({ status: "verified", actionId: PID, outcome: "sent" }) };
const draw = (props: Partial<React.ComponentProps<typeof MailCompose>> = {}) => render(<MailCompose laneId="PKG" messageId="m1" replyAll={{ offered: true, reason: null }} forward initialMode={null} {...props} />);
const body = () => screen.getByTestId("mail-compose-body") as HTMLTextAreaElement;
const chips = (id: string) => [...screen.getByTestId(id).querySelectorAll('[data-testid$="-chip"] > span:first-child')].map((e) => e.textContent);
const ready = () => screen.findByTestId("mail-compose-sends-as");
const type = (text: string) => fireEvent.change(body(), { target: { value: text } });
const addTo = (field: "to" | "cc", address: string) => {
  const input = screen.getByTestId(`mail-compose-${field}-input`);
  fireEvent.change(input, { target: { value: address } });
  fireEvent.keyDown(input, { key: "Enter" });
};
async function openForward() {
  fireEvent.click(screen.getByTestId("mail-compose-forward"));
  await ready();
}
async function fill(text = "FYI, see below.") {
  addTo("to", "dave@beta.example.test");
  type(text);
}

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
  it("Forward is drawn next to Reply and Reply all; closed until pressed; no request until then", () => {
    const s = fakeServer(context());
    draw();
    for (const id of ["mail-compose-reply", "mail-compose-reply-all", "mail-compose-forward"]) expect(screen.getByTestId(id)).toBeTruthy();
    expect(screen.getByTestId("mail-compose-forward").textContent).toBe("Forward");
    expect(screen.queryByTestId("mail-compose-panel")).toBeNull();
    expect(s.calls).toEqual([]);
  });
  it("without the forward prop (the older callers) no Forward button is drawn", () => {
    draw({ forward: false });
    expect(screen.queryByTestId("mail-compose-forward")).toBeNull();
  });
  it("spec 3.7: a mail that cannot be replied to (no thread, a no-reply sender) shows Forward alone: no Reply, no Reply all, no Reply-all reason", () => {
    draw({ reply: false, replyAll: { offered: false, reason: "This mail went to more than 50 people. Use Reply and add people yourself." } });
    expect(screen.getByTestId("mail-compose-forward")).toBeTruthy();
    expect(screen.queryByTestId("mail-compose-reply")).toBeNull();
    expect(screen.queryByTestId("mail-compose-reply-all")).toBeNull();
    expect(screen.queryByTestId("mail-compose-reply-all-note")).toBeNull();
  });
  it("a hand-made ?compose= for a mode that is not offered opens nothing (reply on a mail that cannot be replied to; forward when it is not drawn)", async () => {
    const s = fakeServer(context());
    draw({ reply: false, initialMode: "reply" });
    draw({ forward: false, initialMode: "forward", messageId: "m2" });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("mail-compose-panel")).toBeNull();
    expect(s.calls).toEqual([]);
  });
});

describe("opening Forward (3.4.5)", () => {
  it("asks the server for the forward context without a body; To and Cc are empty; the subject is the server's fixed 'Fwd:' line and read-only; 'Sends as'; no Draft with AI even when the company allows it", async () => {
    const s = fakeServer(context({ aiAllowed: true }));
    draw();
    await openForward();
    expect(s.calls).toEqual([{ action: "reply_context", messageId: "m1", mode: "forward", preview: false }]);
    expect(chips("mail-compose-to")).toEqual([]);
    expect(chips("mail-compose-cc")).toEqual([]);
    const subject = screen.getByTestId("mail-compose-subject") as HTMLInputElement;
    expect(subject.value).toBe("Fwd: Quarterly numbers");
    expect(subject.readOnly).toBe(true);
    expect(screen.getByTestId("mail-compose-sends-as").textContent).toContain(`Sends as ${ME}`);
    expect(screen.queryByTestId("mail-compose-ai")).toBeNull();
    expect(screen.queryByText("Draft with AI")).toBeNull();
    expect(screen.queryByTestId("mail-compose-derived")).toBeNull();
    expect(screen.getByTestId("mail-compose-panel").getAttribute("data-mode")).toBe("forward");
    expect(screen.getByRole("heading", { name: "Forward" })).toBeTruthy();
  });
  it("the line under the text box names the sender and the date and says attachments are not forwarded; nothing of the original is shown or requested", async () => {
    fakeServer(context());
    draw();
    await openForward();
    const note = screen.getByTestId("mail-compose-forward-note").textContent;
    expect(note).toBe("The original mail (from Alice Alpha, Tue, Nov 10, 4:12 PM ET) is added below your text when it is sent. Attachments are not forwarded.");
    expect(document.body.textContent).not.toContain(ORIGINAL_CANARY);
  });
  it("Reply all's people never appear: a forward starts with nobody even for a mail with many recipients", async () => {
    fakeServer(context());
    draw({ replyAll: { offered: true, reason: null } });
    await openForward();
    expect(chips("mail-compose-to")).toEqual([]);
    expect(chips("mail-compose-cc")).toEqual([]);
  });
  it("sending as the capability says: when sending is not enabled or not live the message is shown and Send is off", async () => {
    fakeServer(context({ send: { enabled: false, message: "Sending is not enabled for this company yet", settingsHref: null } }));
    draw();
    await openForward();
    expect(screen.getByTestId("mail-compose-disabled-reason").textContent).toContain("Sending is not enabled for this company yet");
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
  it("a company that stores no outbound drafts cannot send from here, and nothing is kept in the tab", async () => {
    fakeServer(context({ storesDrafts: false }));
    draw();
    await openForward();
    expect(screen.getByTestId("mail-compose-refused")).toBeTruthy();
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
    await fill();
    await new Promise((r) => setTimeout(r, 600));
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("Send = propose_forward then approve (acceptance 9 and 11, the composer side)", () => {
  it("one propose_forward with exactly the message, the typed people and the text and baseHash null (no subject, mailbox, thread, mode or forwardOf), then one approve of the returned hash; 'Sent'; no refresh, no navigation", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openForward();
    addTo("to", "Dave@Beta.example.test");
    addTo("cc", "carol@alpha.example.test");
    type("FYI, see below.");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-result")).textContent).toContain("Sent.");
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_forward", "approve"]);
    expect(s.calls[1]).toEqual({ action: "propose_forward", messageId: "m1", to: ["dave@beta.example.test"], cc: ["carol@alpha.example.test"], bodyText: "FYI, see below.", baseHash: null });
    expect(s.calls[2]).toEqual({ action: "approve", id: PID, hashSeen: HASH });
    expect(nav.refresh).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
    expect(mailComposeDrafts.read("PKG", "u1", "m1:forward")).toBeNull();
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
  it("acceptance 11: a double click is one propose_forward and one approve", async () => {
    let release: (v: Reply) => void = () => undefined;
    const s = fakeServer({ ...context(), propose_forward: () => new Promise<Reply>((r) => (release = r)), approve: sendOk.approve });
    draw();
    await openForward();
    await fill();
    const send = screen.getByTestId("mail-compose-send");
    fireEvent.click(send);
    fireEvent.click(send);
    fireEvent.click(send);
    release(ok({ id: PID, hash: HASH }));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls.filter((c) => c.action === "propose_forward")).toHaveLength(1);
    expect(s.calls.filter((c) => c.action === "approve")).toHaveLength(1);
  });
  it("no keyboard shortcut sends: Enter, Ctrl+Enter and Cmd+Enter in the text box and the address boxes request nothing", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openForward();
    await fill();
    for (const target of [body(), screen.getByTestId("mail-compose-to-input"), screen.getByTestId("mail-compose-cc-input")]) {
      fireEvent.keyDown(target, { key: "Enter" });
      fireEvent.keyDown(target, { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(target, { key: "Enter", metaKey: true });
    }
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
  });
  it("refuses no recipient, a bad address and an empty text before any request", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    draw();
    await openForward();
    type("Hello");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toContain("Add at least one recipient in To.");
    addTo("to", "dave@beta.example.test");
    type("   ");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(screen.getByTestId("mail-compose-error").textContent).toContain("Write your message first."));
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
  });
  it("the sending mailbox as a recipient: the server refuses it (400), its line is shown and nothing is approved", async () => {
    const s = fakeServer({ ...context(), propose_forward: () => ({ status: 400, data: { error: "invalid", message: "The approval request is not valid." } }), approve: sendOk.approve });
    draw();
    await openForward();
    addTo("to", ME);
    type("Hello");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toContain("not valid");
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_forward"]);
  });
  it("'Sent, checking' when the mailbox accepted it and the copy is not visible yet (never a second send)", async () => {
    fakeServer({ ...context(), propose_forward: sendOk.propose_forward, approve: () => ok({ status: "sent_unverified", actionId: PID, outcome: "unknown" }) });
    draw();
    await openForward();
    await fill();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    const r = await screen.findByTestId("mail-compose-result");
    expect(r.getAttribute("data-outcome")).toBe("checking");
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the failure texts (acceptance 10) reach the person as 'Not sent' with the text kept", () => {
  for (const code of ["forward_source_gone", "forward_too_long", "forward_not_forwardable"] as const) {
    it(`${code}: 'Not sent.' and the fixed text; the person's text and people are kept; Send is on again; the next Send proposes afresh (baseHash null: the failed proposal is over)`, async () => {
      let n = 0;
      const s = fakeServer({ ...context(), propose_forward: () => ok({ id: PID, hash: n++ === 0 ? HASH : HASH2 }), approve: () => ok({ status: "failed", actionId: PID, failureCode: code, outcome: "failed" }) });
      draw();
      await openForward();
      await fill("Keep this text");
      fireEvent.click(screen.getByTestId("mail-compose-send"));
      const r = await screen.findByTestId("mail-compose-result");
      expect(r.getAttribute("data-outcome")).toBe("failed");
      expect(r.textContent).toBe(`Not sent. ${FORWARD_FAILED[code]}`);
      expect(body().value).toBe("Keep this text");
      expect(chips("mail-compose-to")).toEqual(["dave@beta.example.test"]);
      expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(screen.getByTestId("mail-compose-send"));
      await waitFor(() => expect(s.calls.filter((c) => c.action === "propose_forward")).toHaveLength(2));
      expect(s.calls.filter((c) => c.action === "propose_forward").map((c) => c.baseHash)).toEqual([null, null]);
    });
  }
  it("an unknown outcome (a server error after approve) says check Sent and offers no retry", async () => {
    fakeServer({ ...context(), propose_forward: sendOk.propose_forward, approve: () => ({ status: 503, data: {} }) });
    draw();
    await openForward();
    await fill();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(screen.getByTestId("mail-compose-result").getAttribute("data-outcome")).toBe("unknown"));
    expect(screen.getByTestId("mail-compose-result").textContent).toBe(UNKNOWN_MESSAGE);
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
  it("a network failure after propose is unknown too: never a blind retry", async () => {
    fakeServer({ ...context(), propose_forward: sendOk.propose_forward, approve: () => "network" });
    draw();
    await openForward();
    await fill();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(screen.getByTestId("mail-compose-result").getAttribute("data-outcome")).toBe("unknown"));
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Send approves only what the composer showed (baseHash)", () => {
  it("a pending forward that was loaded sends its hash as baseHash; its Bcc is shown read-only and named in the Send line", async () => {
    const proposal = { id: PID, hash: HASH, expiresAt: "2026-11-14T12:00:00Z", to: ["dave@beta.example.test"], cc: [], bcc: ["boss@pkg.example.test"], bodyText: "Saved text", origin: "owner" as const, derivedFromRetrieved: false, rationale: null };
    const s = fakeServer({ ...context({ proposal }), propose_forward: () => ok({ id: PID, hash: HASH2 }), approve: sendOk.approve });
    draw();
    await openForward();
    expect(body().value).toBe("Saved text");
    expect(chips("mail-compose-to")).toEqual(["dave@beta.example.test"]);
    expect(screen.getByTestId("mail-compose-bcc").textContent).toContain("boss@pkg.example.test");
    expect(screen.getByTestId("mail-compose-flags").textContent).toContain("Hidden copy (Bcc)");
    expect(screen.getByTestId("mail-compose-sends-as").textContent).toContain("boss@pkg.example.test");
    expect(screen.queryByTestId("mail-compose-own-recipients")).toBeNull(); // a forward has no default people to differ from
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls[1]).toMatchObject({ action: "propose_forward", baseHash: HASH });
  });
  it("`changed`: the context is reloaded, the typed text stays, the forward's own fixed line is shown, and nothing is approved in that request", async () => {
    let loads = 0;
    const s = fakeServer({
      reply_context: () => ok({ context: fwdContext("m1", loads++ === 0 ? {} : { proposal: { id: PID, hash: HASH2, expiresAt: "2026-11-14T12:00:00Z", to: ["x@beta.example.test"], cc: [], bcc: [], bodyText: "From another tab", origin: "owner", derivedFromRetrieved: false, rationale: null } }) }),
      propose_forward: () => ({ status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } }),
      approve: sendOk.approve,
    });
    draw();
    await openForward();
    await fill("My text");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toBe(FORWARD_CHANGED);
    expect(body().value).toBe("My text");
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_forward", "reply_context"]);
    // the next Send names the version that is on the server now
    s.calls.length = 0;
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(s.calls.some((c) => c.action === "propose_forward")).toBe(true));
    expect(s.calls.find((c) => c.action === "propose_forward")).toMatchObject({ baseHash: HASH2 });
  });
  it("`changed` and the reloaded forward has a Bcc: the forward's hidden-copy line (no address in it)", async () => {
    let loads = 0;
    fakeServer({
      reply_context: () => ok({ context: fwdContext("m1", loads++ === 0 ? {} : { proposal: { id: PID, hash: HASH2, expiresAt: "2026-11-14T12:00:00Z", to: ["x@beta.example.test"], cc: [], bcc: ["hidden@evil.example.test"], bodyText: "From another tab", origin: "owner", derivedFromRetrieved: false, rationale: null } }) }),
      propose_forward: () => ({ status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } }),
      approve: sendOk.approve,
    });
    draw();
    await openForward();
    await fill("My text");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    const line = (await screen.findByTestId("mail-compose-error")).textContent;
    expect(line).toBe(FORWARD_CHANGED_BCC);
    expect(line).not.toContain("hidden@evil");
  });
  it("`changed` twice in a row: the base moves to each reloaded hash; the third Send carries the second reload's hash; nothing approved before a propose succeeds", async () => {
    let loads = 0;
    let proposes = 0;
    const H3 = "f".repeat(64);
    const prop = (hash: string) => ({ id: PID, hash, expiresAt: "2026-11-14T12:00:00Z", to: ["x@beta.example.test"], cc: [], bcc: [], bodyText: "Other", origin: "owner" as const, derivedFromRetrieved: false, rationale: null });
    const s = fakeServer({
      reply_context: () => ok({ context: fwdContext("m1", loads++ === 0 ? {} : { proposal: prop(loads === 2 ? HASH2 : H3) }) }),
      propose_forward: () => (++proposes < 3 ? { status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } } : ok({ id: PID, hash: HASH })),
      approve: sendOk.approve,
    });
    draw();
    await openForward();
    await fill("My text");
    for (const n of [1, 2]) {
      fireEvent.click(screen.getByTestId("mail-compose-send"));
      await waitFor(() => expect(s.calls.filter((c) => c.action === "reply_context")).toHaveLength(n + 1));
      await waitFor(() => expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(false));
    }
    expect(s.calls.some((c) => c.action === "approve")).toBe(false);
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(s.calls.filter((c) => c.action === "propose_forward").map((c) => c.baseHash)).toEqual([null, HASH2, H3]);
  });
  it("`changed` and the reload fails (503): the fixed could-not-load line, Send is off, nothing approved, a later click makes no request", async () => {
    let loads = 0;
    const s = fakeServer({
      reply_context: () => (loads++ === 0 ? ok({ context: fwdContext("m1") }) : { status: 503, data: { error: "unavailable" } }),
      propose_forward: () => ({ status: 409, data: { error: "changed", message: REPLY_MESSAGES.changed } }),
      approve: sendOk.approve,
    });
    draw();
    await openForward();
    await fill("My text");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    expect((await screen.findByTestId("mail-compose-error")).textContent).toBe(CHANGED_RELOAD_FAILED);
    await waitFor(() => expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true));
    const n = s.calls.length;
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await Promise.resolve();
    expect(s.calls).toHaveLength(n);
    expect(s.calls.some((c) => c.action === "approve")).toBe(false);
  });
  it("a pending proposal of another action type (a saved draft) is not loaded and Send is off with the fixed text", async () => {
    const s = fakeServer({ ...context({ otherDraft: true }), ...sendOk });
    draw();
    await openForward();
    expect(screen.getByTestId("mail-compose-refused").textContent).toBe(REPLY_MESSAGES.save_draft_pending);
    expect((screen.getByTestId("mail-compose-send") as HTMLButtonElement).disabled).toBe(true);
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context"]);
  });
});

describe("step-up round trip (acceptance 13 for a forward): the text and the people are kept", () => {
  it("approve says step_up_required: kept per lane, user, message and mode; back to /PKG/inbox/m1?compose=forward; on return the composer reopens with the text and the recipients and Send edits the same proposal", async () => {
    const s = fakeServer({ ...context(), propose_forward: sendOk.propose_forward, approve: () => ({ status: 403, data: { error: "step_up_required" } }) });
    draw();
    await openForward();
    await fill("My careful note");
    addTo("cc", "carol@alpha.example.test");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(nav.push).toHaveBeenCalledTimes(1));
    expect(nav.push).toHaveBeenCalledWith(`/mfa?reauth=1&next=${encodeURIComponent("/PKG/inbox/m1?compose=forward")}`);
    expect(Object.keys(window.sessionStorage)).toEqual(["nichols:mail-compose:PKG:u1:m1:forward"]);
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply")).toBeNull();
    expect(mailComposeDrafts.read("PKG", "u1", "m1:forward")).toMatchObject({ to: "dave@beta.example.test", cc: "carol@alpha.example.test", body: "My careful note", serverVersion: HASH });
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_forward", "approve"]);
    cleanup();

    window.history.replaceState(null, "", "/PKG/inbox/m1?compose=forward");
    const back = fakeServer({ ...context({ proposal: { id: PID, hash: HASH, expiresAt: "2026-11-14T12:00:00Z", to: ["dave@beta.example.test"], cc: ["carol@alpha.example.test"], bcc: [], bodyText: "My careful note", origin: "owner", derivedFromRetrieved: false, rationale: null } }), propose_forward: sendOk.propose_forward, approve: sendOk.approve });
    draw({ initialMode: "forward" });
    await ready();
    expect(back.calls).toEqual([{ action: "reply_context", messageId: "m1", mode: "forward", preview: false }]);
    expect(body().value).toBe("My careful note");
    expect(chips("mail-compose-to")).toEqual(["dave@beta.example.test"]);
    expect(chips("mail-compose-cc")).toEqual(["carol@alpha.example.test"]);
    expect(screen.getByTestId("mail-compose-restored")).toBeTruthy();
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(nav.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    expect(back.calls.map((c) => c.action)).toEqual(["reply_context", "propose_forward", "approve"]);
    expect(back.calls[1]).toMatchObject({ baseHash: HASH, bodyText: "My careful note" });
  });
  it("the Forward text and a Reply text of the same mail are kept apart; sign-out removes both", async () => {
    mailComposeDrafts.write("PKG", "u1", "m1:reply", { to: "a@b.example.test", cc: "", body: "reply text", serverVersion: "none" });
    fakeServer(context());
    draw();
    await openForward();
    await fill("forward text");
    await new Promise((r) => setTimeout(r, 650));
    expect(mailComposeDrafts.read("PKG", "u1", "m1:forward")).toMatchObject({ body: "forward text", to: "dave@beta.example.test" });
    expect(mailComposeDrafts.read("PKG", "u1", "m1:reply")).toMatchObject({ body: "reply text" });
    clearAllDrafts();
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe("hidden copies and other mails", () => {
  it("a forward composer whose mail is not the address's mail makes no request and writes no draft", async () => {
    const s = fakeServer({ ...context(), ...sendOk });
    nav.path = "/PKG/inbox/OTHER";
    window.history.replaceState(null, "", "/PKG/inbox/OTHER?compose=forward");
    draw({ initialMode: "forward" });
    await new Promise((r) => setTimeout(r, 50));
    expect(s.calls).toEqual([]);
    expect(window.location.search).toBe("?compose=forward");
    expect(window.sessionStorage.length).toBe(0);
  });
  it("an open Forward of mail A does not appear, prefilled, on mail B; no fixed element ids", async () => {
    fakeServer(context());
    const { rerender } = draw();
    await openForward();
    await fill("text for A");
    nav.path = "/PKG/inbox/m2";
    rerender(<MailCompose laneId="PKG" messageId="m2" replyAll={{ offered: true, reason: null }} forward initialMode={null} />);
    expect(screen.queryByTestId("mail-compose-panel")).toBeNull();
    for (const el of document.querySelectorAll("[id]")) expect(el.id, el.outerHTML.slice(0, 80)).not.toMatch(/^(mail-compose|forward)/);
  });
});

describe("after a failed send the next Send proposes afresh (also for Reply: the failed proposal is over, so baseHash is null again)", () => {
  it("Reply: a failed approve, then Send again sends baseHash null (not the failed proposal's hash, which would answer `changed`)", async () => {
    const s = fakeServer({
      reply_context: (b) => ok({ context: { ...fwdContext(String(b.messageId)), mode: "reply", subject: "Re: Quarterly numbers", defaults: { to: ["alice@alpha.example.test"], cc: [] } } }),
      propose_reply: () => ok({ id: PID, hash: HASH }),
      approve: () => ok({ status: "failed", actionId: PID, failureCode: "execution_refused", outcome: "failed" }),
    });
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply"));
    await ready();
    type("Noted");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(s.calls.filter((c) => c.action === "propose_reply")).toHaveLength(2));
    expect(s.calls.filter((c) => c.action === "propose_reply").map((c) => c.baseHash)).toEqual([null, null]);
  });
  it("Reply all: the same reset after a failed send", async () => {
    const s = fakeServer({
      reply_context: (b) => ok({ context: { ...fwdContext(String(b.messageId)), mode: "reply_all", replyAll: { offered: true }, subject: "Re: Quarterly numbers", defaults: { to: ["alice@alpha.example.test", "bob@beta.example.test"], cc: [] } } }),
      propose_reply: () => ok({ id: PID, hash: HASH }),
      approve: () => ok({ status: "failed", actionId: PID, failureCode: "execution_refused", outcome: "failed" }),
    });
    draw();
    fireEvent.click(screen.getByTestId("mail-compose-reply-all"));
    await ready();
    type("Noted");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await screen.findByTestId("mail-compose-result");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    await waitFor(() => expect(s.calls.filter((c) => c.action === "propose_reply")).toHaveLength(2));
    expect(s.calls.filter((c) => c.action === "propose_reply").map((c) => c.baseHash)).toEqual([null, null]);
  });
  it("forward_already_pending (409, the pending forward is not in the list): the fixed text, the text kept, a link to Approvals, nothing approved", async () => {
    const s = fakeServer({ ...context(), propose_forward: () => ({ status: 409, data: { error: "forward_already_pending", message: "A forward of this mail is already waiting on the Approvals page." } }), approve: sendOk.approve });
    draw();
    await openForward();
    await fill("Keep me");
    fireEvent.click(screen.getByTestId("mail-compose-send"));
    const e = await screen.findByTestId("mail-compose-error");
    expect(e.textContent).toContain("A forward of this mail is already waiting on the Approvals page.");
    expect(screen.getByTestId("mail-compose-approvals-link").getAttribute("href")).toBe("/PKG/approvals");
    expect(body().value).toBe("Keep me");
    expect(s.calls.map((c) => c.action)).toEqual(["reply_context", "propose_forward"]);
  });
});
