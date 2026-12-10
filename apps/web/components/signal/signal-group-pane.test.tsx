// @vitest-environment jsdom
// T-401: the open Signal conversation on the group Messages page. The company page's own parts, drawn for the row's company: messages, the composer with its gates (for the owner of the connection only), live updates and the
// read marker of the open conversation only; the step-up and "Load earlier" come back to the GROUP address with the same conversation open. Synthetic data only.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/group/messages" }));
const signalPageFor = vi.fn();
const signalSendViewsFor = vi.fn();
vi.mock("@/lib/signal-texts-real", () => ({ signalPageFor: (...a: unknown[]) => signalPageFor(...a) }));
vi.mock("@/lib/signal-send-real", () => ({ signalSendViewsFor: (...a: unknown[]) => signalSendViewsFor(...a) }));
vi.mock("./signal-live", () => ({
  SignalLive: (p: { laneId: string; conversationId: string }) => <span data-testid="live" data-lane={p.laneId} data-conv={p.conversationId} />,
  SignalReadMarker: (p: { laneId: string; conversationId: string; readThrough: string }) => <span data-testid="marker" data-lane={p.laneId} data-conv={p.conversationId} data-through={p.readThrough} />,
}));
vi.mock("./signal-composer", () => ({ SignalComposer: (p: { laneId: string; conversationId: string; returnTo?: string }) => <span data-testid="composer" data-lane={p.laneId} data-return={p.returnTo} /> }));
import { SignalGroupPane } from "./signal-group-pane";

const K1 = "00000000-0000-4000-8000-0000000401a1";
const C1 = "00000000-0000-4000-8000-0000000401c1";
const OPEN = `/group/messages?signal=${K1}&signal_company=AA`;
const view = (over: Record<string, unknown> = {}, unread = true) => ({
  kind: "linked",
  linkedAt: null,
  bands: [],
  conversations: [{ id: K1, connectionId: C1, group: false, title: "Ann Example", at: "2026-12-09T14:50:00.000Z", time: "9:50 AM", unread, preview: "hi" }],
  open: { id: K1, title: "Ann Example", group: false, messages: [{ id: "m1", fromSelf: false, sender: "", at: "2026-12-09T14:40:00.000Z", kind: "text", body: "<b>hello</b>", attachments: 0, edited: false, expiresAt: null }], more: true, pages: 1 },
  missing: false,
  stamp: "s1",
  send: { connections: [], laneSendFeature: true, bridge: null, keepsText: true },
  ...over,
});
const draw = async (pages: unknown = undefined) => render(await SignalGroupPane({ laneId: "AA", laneName: "Alpha Co", conversationId: K1, pages, listHref: "/group/messages?source=signal", openHref: OPEN }));

beforeEach(() => {
  signalPageFor.mockReset().mockResolvedValue(view());
  signalSendViewsFor.mockReset().mockResolvedValue({ [C1]: { kind: "ready" } });
});
afterEach(cleanup);

describe("the Signal pane of the group Messages page", () => {
  it("reads the ROW's company with the group surface, draws the messages as text, the composer for that company, live updates and the read marker of the open conversation only", async () => {
    await draw("2");
    expect(signalPageFor).toHaveBeenCalledWith("AA", { conv: K1, pages: "2" }, "group");
    expect(screen.getByTestId("signal-text").textContent).toBe("<b>hello</b>"); // React text, never markup
    expect(screen.getByTestId("composer").getAttribute("data-lane")).toBe("AA");
    expect(screen.getByTestId("composer").getAttribute("data-return")).toBe(OPEN); // the step-up comes back to the group page with this conversation open
    expect(screen.getByTestId("live").getAttribute("data-conv")).toBe(K1);
    expect(screen.getByTestId("marker").getAttribute("data-through")).toBe("2026-12-09T14:40:00.000Z");
    expect(screen.getByTestId("signal-open-in-company").getAttribute("href")).toBe(`/AA/texts?conv=${K1}`);
  });

  it("back and 'Load earlier' are the group's addresses, not the company's", async () => {
    await draw();
    expect(screen.getByTestId("signal-back").getAttribute("href")).toBe("/group/messages?source=signal");
    expect(screen.getByTestId("signal-load-earlier").getAttribute("href")).toBe(`${OPEN}&pages=2`);
  });

  it("every gate as the company page draws it: a gate that is off is ONE fixed line; the authenticator link returns to the group address; not the owner: nothing", async () => {
    signalSendViewsFor.mockResolvedValue({ [C1]: { kind: "off", reason: "step_up" } });
    await draw();
    const unlock = screen.getByTestId("signal-unlock");
    expect(decodeURIComponent(unlock.getAttribute("href") ?? "")).toBe(`/mfa?reauth=1&next=${OPEN}`);
    cleanup();
    signalSendViewsFor.mockResolvedValue({ [C1]: { kind: "off", reason: "not_on" } });
    await draw();
    expect(screen.getByTestId("signal-send-off").getAttribute("data-reason")).toBe("not_on");
    cleanup();
    signalSendViewsFor.mockResolvedValue({});
    await draw();
    expect(screen.queryByTestId("composer")).toBeNull();
    expect(screen.queryByTestId("signal-send-off")).toBeNull();
  });

  it("no read marker for a conversation with nothing unread; a failed gate read draws no composer", async () => {
    signalPageFor.mockResolvedValue(view({}, false));
    signalSendViewsFor.mockRejectedValue(new Error("x"));
    await draw();
    expect(screen.queryByTestId("marker")).toBeNull();
    expect(screen.queryByTestId("composer")).toBeNull();
  });

  it("a conversation the company's read does not give is one fixed line and a way back", async () => {
    signalPageFor.mockResolvedValue(view({ open: null, missing: true }));
    await draw();
    expect(screen.getByTestId("signal-group-pane-state")).toBeTruthy();
    expect(screen.queryByTestId("composer")).toBeNull();
    cleanup();
    signalPageFor.mockResolvedValue({ kind: "unavailable" });
    await draw();
    expect(screen.getByTestId("signal-group-pane-state")).toBeTruthy();
  });
});
