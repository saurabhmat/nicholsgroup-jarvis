// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index into data they just built */
// T-398 (docs/specs/signal.md 10.3, 10.5, 10.6): the Signal composer at desktop (1280) and phone (375) width, the gates that replace it, and "New message", over a fake fetch (nothing is sent anywhere). Synthetic data only
// (Alpha Co, example.test, made-up names). Covered: the one line under the box and no AI draft; the request is exactly four keys with the hash of the text shown; Sending… -> Sent / Sent to some members only /
// Not sent (the text STAYS) / Outcome unknown (the text is NOT put back and not offered for a resend); the request id (made once per composed message, reused on a retry of the same text, renewed after a terminal answer or
// a change of text); a double click is one request; Ctrl/Cmd+Enter on a wide screen only, Enter is a new line; the step-up trip comes back to the same conversation; one line per gate; the phone layout classes.
// jsdom evaluates no CSS: the phone layout is checked through the classes that make it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push, refresh: nav.refresh, replace: vi.fn() }), usePathname: () => "/AA/texts" }));
vi.mock("@/lib/signal-texts-real", () => ({ signalPageFor: async () => ({ kind: "not_set_up" }) }));
vi.mock("@/lib/signal-send-real", () => ({ signalSendViewsFor: async () => ({}) }));

import { SignalComposer } from "./signal-composer";
import { SignalNewMessage } from "./signal-new-message";
import { SignalSendSlot } from "./signal-send-slot";
import { SignalScreen } from "./signal-messages-page";
import { SIGNAL_COMPOSER_TEXT, SIGNAL_GATE_TEXT, SIGNAL_NEW_TEXT, SIGNAL_OFF_TEXT, SIGNAL_UNKNOWN_TEXT, signalSendHash } from "@/lib/signal-send-text";
import type { SignalSendOff, SignalSendView } from "@/lib/signal-send-gates";
import type { SignalConversationRow, SignalPageView } from "@/lib/signal-texts";

const CONV = "00000000-0000-4000-8000-0000000398a1";
const C1 = "00000000-0000-4000-8000-0000000398c1";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const at = (w: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
  window.matchMedia = ((q: string) => ({ matches: q.includes("min-width: 1024px") ? w >= 1024 : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never;
};

type Reply = { status: number; body: unknown } | "throw" | "hang";
let queue: Reply[];
let fallback: Reply;
let requests: { url: string; init: RequestInit; body: Record<string, unknown> }[];
let release: (() => void) | null;
const fetchMock = vi.fn((url: string, init?: RequestInit) => {
  requests.push({ url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
  const answer = queue.length > 0 ? (queue.shift() as Reply) : fallback;
  if (answer === "throw") return Promise.reject(new Error("network down"));
  if (answer === "hang") return new Promise<Response>((res) => (release = () => res(new Response(JSON.stringify({ ok: true, state: "sent" }), { status: 200 }))));
  return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } }));
});
beforeEach(() => {
  at(1280);
  queue = [];
  fallback = { status: 200, body: { ok: true, state: "sent" } };
  requests = [];
  release = null;
  nav.push.mockClear();
  nav.refresh.mockClear();
  fetchMock.mockClear();
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const box = () => screen.getByTestId("signal-input") as HTMLTextAreaElement;
const sendBtn = () => screen.getByTestId("signal-send") as HTMLButtonElement;
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
const press = async () => {
  await act(async () => {
    fireEvent.click(sendBtn());
  });
};
const settled = async () => waitFor(() => expect(screen.queryByText(SIGNAL_COMPOSER_TEXT.sending, { selector: "span" })).toBeNull());
const draw = () => render(<SignalComposer laneId="AA" conversationId={CONV} />);

describe("the composer", () => {
  it.each([1280, 375])("at %ipx: a plain text box, Send, the one line, a label; no AI draft, no attachment, no recipient field, no bulk", (w) => {
    at(w);
    draw();
    expect(box().tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText(SIGNAL_COMPOSER_TEXT.label)).toBe(box());
    expect(sendBtn().textContent).toBe("Send");
    expect(sendBtn().disabled).toBe(true);
    expect(screen.getByTestId("signal-send-line").textContent).toContain("Send posts this exact text to Signal as you (logged).");
    const everything = document.body.textContent ?? "";
    expect(everything).not.toMatch(/\bAI\b|draft|suggest|improve|rewrite|assistant|attach|schedule|\blater\b/);
    expect(document.querySelectorAll("input, select, [type=file]").length).toBe(0);
  });

  it("sends exactly four keys: the conversation, the NORMALISED text, its SHA-256 and a version-4 request id; to the portal's own route, same origin", async () => {
    draw();
    type("  Hello\r\nthere  ");
    await press();
    await settled();
    expect(requests).toHaveLength(1);
    const r = requests[0]!;
    expect(r.url).toBe("/api/lanes/AA/texts/send");
    expect(r.init.method).toBe("POST");
    expect(r.init.credentials).toBe("same-origin");
    expect(Object.keys(r.body).sort()).toEqual(["clientRequestId", "conversationId", "text", "textHash"]);
    expect(r.body.conversationId).toBe(CONV);
    expect(r.body.text).toBe("Hello\nthere");
    expect(r.body.textHash).toBe(await signalSendHash("Hello\nthere"));
    expect(String(r.body.clientRequestId)).toMatch(UUID_V4);
  });

  it("Sending… while the request is open, then Sent: the box is emptied and the page is drawn again once", async () => {
    fallback = "hang";
    draw();
    type("Hi");
    await press();
    expect(sendBtn().disabled).toBe(true);
    expect(sendBtn().textContent).toBe("Sending…");
    expect(within(screen.getByTestId("signal-send-state")).getByText("Sending…")).toBeTruthy();
    await waitFor(() => expect(release).not.toBeNull()); // the hash is computed first: the request leaves a moment later
    await act(async () => release?.());
    await waitFor(() => expect(screen.getByTestId("signal-send-state").textContent).toBe("Sent"));
    expect(box().value).toBe("");
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("Sent to some members only (partial): terminal, the box is emptied", async () => {
    fallback = { status: 200, body: { ok: true, state: "partial" } };
    draw();
    type("Hi group");
    await press();
    await waitFor(() => expect(screen.getByTestId("signal-send-state").textContent).toContain("Sent to some members only"));
    expect(box().value).toBe("");
  });

  it("Not sent: the code's fixed sentence, THE TEXT STAYS in the box; the next press is a NEW message (a new id)", async () => {
    queue = [{ status: 200, body: { ok: true, state: "not_sent", code: "rate_limited", message: "Not sent. Try again in a minute." } }];
    draw();
    type("Keep me");
    await press();
    await waitFor(() => expect(screen.getByTestId("signal-not-sent").textContent).toContain("Not sent. Try again in a minute."));
    expect(box().value).toBe("Keep me");
    await press();
    await settled();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.body.clientRequestId).not.toBe(requests[0]!.body.clientRequestId);
    expect(box().value).toBe(""); // the second answer was Sent
  });

  it.each(Object.entries(SIGNAL_GATE_TEXT).filter(([g]) => g !== "step_up_required"))("a refusal at the gate %s shows its fixed sentence and keeps the text", async (gate, sentence) => {
    fallback = { status: 200, body: { ok: true, state: "refused", gate } };
    draw();
    type("Still here");
    await press();
    await waitFor(() => expect(screen.getByTestId("signal-not-sent").textContent).toContain(sentence));
    expect(box().value).toBe("Still here");
    expect(screen.queryByTestId("signal-unknown")).toBeNull();
  });

  it("Outcome unknown: the fixed sentence, the text is NOT put back and NOT offered for a resend; typing the same text again is the SAME attempt", async () => {
    fallback = { status: 200, body: { ok: true, state: "unknown", reason: "outcome_unknown" } };
    draw();
    type("Maybe sent");
    await press();
    await waitFor(() => expect(screen.getByTestId("signal-unknown")).toBeTruthy());
    expect(screen.getByTestId("signal-unknown").textContent).toContain(SIGNAL_UNKNOWN_TEXT.outcome_unknown);
    expect(screen.getByTestId("signal-unknown").textContent).toContain("Outcome unknown");
    expect(box().value).toBe("");
    expect(sendBtn().disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/\bresend\b|\bretry\b|send it again/i);
    // typing the same text again maps to the same id: the server answers the same action, never a second send
    type("Maybe sent");
    await press();
    await settled();
    expect(requests[1]!.body.clientRequestId).toBe(requests[0]!.body.clientRequestId);
  });

  it("a network failure is an unknown outcome, never 'Not sent'; a non-JSON answer too; a 5xx too", async () => {
    for (const reply of ["throw", { status: 502, body: { error: "unknown_outcome" } }, { status: 500, body: null }] as Reply[]) {
      queue = [reply];
      const { unmount } = draw();
      type("Hello");
      await press();
      await waitFor(() => expect(screen.getByTestId("signal-unknown")).toBeTruthy());
      expect(screen.queryByTestId("signal-not-sent")).toBeNull();
      unmount();
    }
  });
});

describe("the request id", () => {
  it("is made once for a text and reused on a retry of the same text (a 429), renewed after a terminal answer and for a changed text", async () => {
    queue = [{ status: 429, body: { error: "rate_limited", seconds: 2 } }, { status: 200, body: { ok: true, state: "sent" } }, { status: 200, body: { ok: true, state: "sent" } }, { status: 200, body: { ok: true, state: "sent" } }];
    draw();
    type("Same text");
    await press();
    await waitFor(() => expect(screen.getByTestId("signal-not-sent").textContent).toContain(SIGNAL_COMPOSER_TEXT.tooSoon));
    expect(box().value).toBe("Same text");
    await press(); // the retry: the same id
    await waitFor(() => expect(box().value).toBe(""));
    expect(requests[1]!.body.clientRequestId).toBe(requests[0]!.body.clientRequestId);
    type("Same text"); // a terminal answer ended that attempt: the same words again are a new message
    await press();
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[2]!.body.clientRequestId).not.toBe(requests[0]!.body.clientRequestId);
    await waitFor(() => expect(box().value).toBe(""));
    type("Different text");
    await press();
    await waitFor(() => expect(requests).toHaveLength(4));
    expect(requests[3]!.body.clientRequestId).not.toBe(requests[2]!.body.clientRequestId);
  });
});

describe("one press is one request", () => {
  it("a double click and a held Ctrl+Enter make ONE request while the first is open", async () => {
    fallback = "hang";
    draw();
    type("Once");
    await act(async () => {
      fireEvent.click(sendBtn());
      fireEvent.click(sendBtn());
      fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    });
    await waitFor(() => expect(release).not.toBeNull());
    expect(requests).toHaveLength(1);
    await act(async () => release?.());
    await waitFor(() => expect(box().value).toBe(""));
    expect(requests).toHaveLength(1);
  });
});

describe("the keyboard", () => {
  it("Ctrl+Enter and Cmd+Enter send on a wide screen; plain Enter and Shift+Enter do not", async () => {
    draw();
    type("Keyed");
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(requests).toHaveLength(0);
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
    });
    await waitFor(() => expect(requests).toHaveLength(1));
  });
  it("on a phone only the button sends: Ctrl+Enter does nothing, and the shortcut hint is not drawn there (class)", async () => {
    at(375);
    draw();
    type("Phone");
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    });
    expect(requests).toHaveLength(0);
    expect(screen.getByTestId("signal-send-line").innerHTML).toContain("max-lg:hidden");
    await press();
    await waitFor(() => expect(requests).toHaveLength(1));
  });
  it("not while an input method is composing", () => {
    draw();
    type("Compose");
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true, isComposing: true });
    expect(requests).toHaveLength(0);
  });
  it("the composer sticks above the phone keyboard and keeps the home-bar inset (classes)", () => {
    draw();
    const cls = screen.getByTestId("signal-composer").className;
    expect(cls).toContain("max-lg:sticky");
    expect(cls).toContain("max-lg:bottom-0");
    expect(cls).toContain("env(safe-area-inset-bottom)");
  });
});

describe("the text rules in the box", () => {
  it("empty, only spaces, and a control character: Send is disabled; over 2,000 characters: disabled with 'Too long for Signal'", () => {
    draw();
    for (const v of ["", "   \n ", "bell\u0007"]) {
      type(v);
      expect(sendBtn().disabled, JSON.stringify(v)).toBe(true);
    }
    type("x".repeat(2001));
    expect(sendBtn().disabled).toBe(true);
    expect(screen.getByTestId("signal-count").textContent).toContain("Too long for Signal");
    type("x".repeat(2000));
    expect(sendBtn().disabled).toBe(false);
  });
});

describe("the authenticator step", () => {
  it("a stale code at the press: the text is kept for the trip, the person goes to the existing step and comes back to THIS conversation; the text returns once", async () => {
    fallback = { status: 403, body: { error: "step_up_required" } };
    const first = draw();
    type("Before the code");
    await press();
    await waitFor(() => expect(nav.push).toHaveBeenCalledTimes(1));
    expect(nav.push).toHaveBeenCalledWith(`/mfa?reauth=1&next=${encodeURIComponent(`/AA/texts?conv=${CONV}`)}`);
    first.unmount();
    fallback = { status: 200, body: { ok: true, state: "sent" } };
    draw(); // back from the step: the text is in the box again, and the copy is gone
    expect(box().value).toBe("Before the code");
    expect(window.sessionStorage.length).toBe(0);
    cleanup();
    draw();
    expect(box().value).toBe("");
  });
  it("the browser's storage refused: the person is not sent away and is told to copy the text", async () => {
    fallback = { status: 403, body: { error: "step_up_required" } };
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    draw();
    type("Cannot keep");
    await press();
    await waitFor(() => expect(screen.getByTestId("signal-not-sent").textContent).toContain(SIGNAL_COMPOSER_TEXT.cannotKeepText));
    expect(nav.push).not.toHaveBeenCalled();
    expect(box().value).toBe("Cannot keep");
    spy.mockRestore();
  });
});

describe("one line in place of the composer per gate", () => {
  const reasons = Object.keys(SIGNAL_OFF_TEXT).filter((r) => r !== "relink" && r !== "step_up") as Exclude<SignalSendOff, "step_up">[];
  it.each(reasons)("%s: its fixed sentence, no box, no button", (reason) => {
    render(<SignalSendSlot laneId="AA" conversationId={CONV} view={{ kind: "off", reason }} />);
    const line = screen.getByTestId("signal-send-off");
    expect(line.textContent).toContain(SIGNAL_OFF_TEXT[reason]);
    expect(line.getAttribute("data-reason")).toBe(reason);
    expect(screen.queryByTestId("signal-input")).toBeNull();
    expect(screen.queryByTestId("signal-send")).toBeNull();
  });
  it("the authenticator code: 'Unlock sending with your authenticator code', a link to the existing step that returns to this very conversation", () => {
    render(<SignalSendSlot laneId="AA" conversationId={CONV} view={{ kind: "off", reason: "step_up" }} />);
    const a = screen.getByTestId("signal-unlock");
    expect(a.textContent).toBe("Unlock sending with your authenticator code");
    expect(a.getAttribute("href")).toBe(`/mfa?reauth=1&next=${encodeURIComponent(`/AA/texts?conv=${CONV}`)}`);
    expect(screen.queryByTestId("signal-input")).toBeNull();
  });
  it("not switched on says the spec's words; unlinked has a link to Settings", () => {
    render(<SignalSendSlot laneId="AA" conversationId={CONV} view={{ kind: "off", reason: "not_on" }} />);
    expect(screen.getByTestId("signal-send-off").textContent).toBe("Sending is not switched on for Signal in this company.");
    cleanup();
    render(<SignalSendSlot laneId="AA" conversationId={CONV} view={{ kind: "off", reason: "unlinked" }} />);
    expect(within(screen.getByTestId("signal-send-off")).getByRole("link").getAttribute("href")).toBe("/AA/settings#connections");
  });
  it("not the owner (none) and no view at all draw NOTHING", () => {
    const { container } = render(<SignalSendSlot laneId="AA" conversationId={CONV} view={{ kind: "none" }} />);
    expect(container.innerHTML).toBe("");
    cleanup();
    expect(render(<SignalSendSlot laneId="AA" conversationId={CONV} view={undefined} />).container.innerHTML).toBe("");
  });
  it("ready draws the composer", () => {
    render(<SignalSendSlot laneId="AA" conversationId={CONV} view={{ kind: "ready" }} />);
    expect(screen.getByTestId("signal-composer")).toBeTruthy();
  });
});

describe("on the page: the composer below the open conversation, New message above the list", () => {
  const conv = (over: Partial<SignalConversationRow> = {}): SignalConversationRow => ({ id: CONV, connectionId: C1, group: false, title: "Direct Friend", at: "2026-12-09T14:50:00.000Z", time: "9:50 AM", unread: false, preview: "", previewFromSelf: false, previewTimed: false, ...over });
  const linked = (open: boolean): SignalPageView => ({
    kind: "linked",
    linkedAt: null,
    bands: [],
    conversations: [conv()],
    open: open ? { id: CONV, title: "Direct Friend", group: false, messages: [], more: false, pages: 1 } : null,
    missing: false,
    stamp: "s",
    send: { connections: [], laneSendFeature: true, bridge: null, keepsText: true },
  });
  const ready: Record<string, SignalSendView> = { [C1]: { kind: "ready" } };
  it("ready: the composer is in the conversation's pane and New message is above", () => {
    render(<>{SignalScreen({ laneId: "AA", view: linked(true), sends: ready })}</>);
    expect(within(screen.getByTestId("signal-right")).getByTestId("signal-composer")).toBeTruthy();
    expect(screen.getByTestId("signal-new-button").textContent).toBe("New message");
  });
  it("sending off: one line in the pane and no New message", () => {
    render(<>{SignalScreen({ laneId: "AA", view: linked(true), sends: { [C1]: { kind: "off", reason: "not_on" } } })}</>);
    expect(within(screen.getByTestId("signal-right")).getByTestId("signal-send-off").textContent).toBe(SIGNAL_OFF_TEXT.not_on);
    expect(screen.queryByTestId("signal-new-button")).toBeNull();
    expect(screen.queryByTestId("signal-composer")).toBeNull();
  });
  it("no conversation open: no composer; New message is still offered, also when there is no conversation yet", () => {
    render(<>{SignalScreen({ laneId: "AA", view: linked(false), sends: ready })}</>);
    expect(screen.queryByTestId("signal-composer")).toBeNull();
    expect(screen.getByTestId("signal-new-button")).toBeTruthy();
    cleanup();
    render(<>{SignalScreen({ laneId: "AA", view: { ...(linked(false) as Extract<SignalPageView, { kind: "linked" }>), conversations: [] }, sends: ready })}</>);
    expect(screen.getByTestId("signal-new-button")).toBeTruthy();
  });
  it("a conversation of a connection the person has no view for (not theirs) draws no composer", () => {
    render(<>{SignalScreen({ laneId: "AA", view: linked(true), sends: { "00000000-0000-4000-8000-0000000398c9": { kind: "ready" } } })}</>);
    expect(screen.queryByTestId("signal-composer")).toBeNull();
  });
});

describe("New message", () => {
  const items = [
    { kind: "group", ref: "Z3JvdXAtb25l", name: "Team Chat" },
    { kind: "contact", ref: "22222222-2222-4222-8222-222222222801", name: "Ann Example" },
    { kind: "contact", ref: "22222222-2222-4222-8222-222222222802", name: "" },
    { kind: "contact", ref: "22222222-2222-4222-8222-222222222803", name: "<img src=x onerror=alert(1)>" },
  ];
  const draw2 = () => render(<SignalNewMessage laneId="AA" connectionId={C1} />);
  const openIt = async () => {
    await act(async () => {
      fireEvent.click(screen.getByTestId("signal-new-button"));
    });
    await waitFor(() => expect(screen.getByTestId("signal-new-list")).toBeTruthy());
  };
  it("reads the portal's own route once when opened, lists names as plain text (a hostile name is text), kinds, no account id or number", async () => {
    fallback = { status: 200, body: { ok: true, items, capped: false } };
    draw2();
    expect(requests).toHaveLength(0); // nothing is read until the panel is opened
    await openIt();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(`/api/lanes/AA/texts/contacts?connection=${C1}`);
    const rows = screen.getAllByTestId("signal-new-item");
    expect(rows.map((r) => r.textContent)).toEqual(["Team ChatGroup", "Ann ExampleContact", "Unknown contactContact", "<img src=x onerror=alert(1)>Contact"]);
    expect(document.querySelectorAll("img, a, script").length).toBe(0);
    expect(document.body.innerHTML).not.toContain("22222222-2222");
    expect(document.body.innerHTML).not.toContain("Z3JvdXAtb25l");
  });
  it("searches in the browser, with no further request", async () => {
    fallback = { status: 200, body: { ok: true, items, capped: false } };
    draw2();
    await openIt();
    fireEvent.change(screen.getByTestId("signal-new-search"), { target: { value: "ann" } });
    expect(screen.getAllByTestId("signal-new-item")).toHaveLength(1);
    fireEvent.change(screen.getByTestId("signal-new-search"), { target: { value: "zzz" } });
    expect(screen.getByText(SIGNAL_NEW_TEXT.empty)).toBeTruthy();
    expect(requests).toHaveLength(1);
  });
  it("choosing one asks the start route (exactly connection, kind, ref), then opens that conversation; a double click is one request", async () => {
    fallback = { status: 200, body: { ok: true, items, capped: false } };
    draw2();
    await openIt();
    queue = [{ status: 200, body: { ok: true, conversationId: CONV } }];
    await act(async () => {
      fireEvent.click(screen.getAllByTestId("signal-new-item")[1]!);
      fireEvent.click(screen.getAllByTestId("signal-new-item")[1]!);
    });
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith(`/AA/texts?conv=${CONV}`));
    const starts = requests.filter((r) => r.url.endsWith("/texts/start"));
    expect(starts).toHaveLength(1);
    expect(starts[0]!.body).toEqual({ connection: C1, kind: "contact", ref: "22222222-2222-4222-8222-222222222801" });
    expect(requests.filter((r) => r.url.includes("/texts/send"))).toHaveLength(0); // nothing is sent here
  });
  it("a refusal shows one fixed line and goes nowhere; a failed list says so, never an empty list", async () => {
    fallback = { status: 200, body: { ok: true, items, capped: true } };
    draw2();
    await openIt();
    expect(screen.getByText(SIGNAL_NEW_TEXT.capped)).toBeTruthy();
    queue = [{ status: 404, body: { error: "not_found" } }];
    await act(async () => {
      fireEvent.click(screen.getAllByTestId("signal-new-item")[0]!);
    });
    await waitFor(() => expect(screen.getByTestId("signal-new-error").textContent).toBe(SIGNAL_NEW_TEXT.startFailed));
    expect(nav.push).not.toHaveBeenCalled();
    cleanup();
    fallback = { status: 503, body: { error: "bridge_unavailable" } };
    draw2();
    await act(async () => {
      fireEvent.click(screen.getByTestId("signal-new-button"));
    });
    await waitFor(() => expect(screen.getByTestId("signal-new-failed").textContent).toBe(SIGNAL_NEW_TEXT.failed));
    expect(screen.queryByTestId("signal-new-list")).toBeNull();
  });
});
