// @vitest-environment jsdom
// T-394 (docs/specs/signal.md 9.3): render tests of the two Settings cards for every state, with synthetic data only (Alpha Co, example.test, a two-digit hint at most), the show-once rule of the
// bridge secrets, and the canary that the link address is drawn as a picture and is nowhere in the page's text, attributes or storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/AA/settings" }));
import { SignalBridgeRow, bridgeStateOf } from "./signal-bridge-row";
import { SignalQr, qrPath } from "./signal-qr";
import { YourSignalRow } from "./signal-your-row";
import { POLL_MAX_MS, POLL_MS } from "@/lib/signal-action-text";
import { SignalRows } from "./signal-connection-section";
import type { SignalBridgeView, YourSignalView } from "@/lib/signal-connection";

const URI = "sgnl://linkdevice?uuid=CANARY-link-uuid&pub_key=CANARY-link-key";
const TO = "CANARY-to-secret-value-0001";
const FROM = "CANARY-from-secret-value-0002";
const READING = { reachable: true, checkedAt: "2026-12-09T15:00:00.000Z", programVersion: "1.0.0", programAgeDays: 10, programState: "ok" as const, programCheckOk: true, instanceOk: true, queuePending: 0, droppedTotal: 0, errorCode: null };
const bridge = (over: Partial<SignalBridgeView> = {}): SignalBridgeView => ({ laneId: "AA", phase: "secrets_created", bridgeId: "alpha-bridge", bridgeUrl: "https://bridge.example.test", createdAt: "2026-12-01T10:00:00.000Z", previousValidUntil: null, stepUpFresh: true, reading: null, variables: { to: "SIGNAL_LANE_AA_TO_BRIDGE", from: "SIGNAL_LANE_AA_FROM_BRIDGE", lanes: "SIGNAL_LANES" }, ...over });
const yours = (over: Partial<YourSignalView> = {}): YourSignalView => ({ laneId: "AA", mayLink: true, paused: false, mine: [], maxAccounts: 1, atLimit: false, stepUpFresh: true, health: null, ...over });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const textOfPage = () => document.body.textContent ?? "";

beforeEach(() => {
  refresh.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Signal bridge card: every state", () => {
  it("not set up for this company", () => {
    render(<SignalBridgeRow laneId="AA" view={bridge({ phase: "not_set_up" })} />);
    expect(screen.getByText("Not set up")).toBeTruthy();
    expect(screen.getByText("Signal is not set up for this company.")).toBeTruthy();
    expect(screen.queryByText("Create secrets")).toBeNull();
  });
  it("set up, no secrets: Create secrets is offered", () => {
    render(<SignalBridgeRow laneId="AA" view={bridge({ phase: "no_secrets", createdAt: null })} />);
    expect(screen.getByText("No secrets")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create secrets" })).toBeTruthy();
  });
  it("secrets created, not checked yet", () => {
    render(<SignalBridgeRow laneId="AA" view={bridge()} />);
    expect(screen.getByText("Secrets created")).toBeTruthy();
    expect(screen.getByText("Not checked yet. Press Check now.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace secrets" })).toBeTruthy();
  });
  it.each([
    ["not reachable", { ...READING, reachable: false, errorCode: "unreachable" }, "Not reachable"],
    ["secrets refused", { ...READING, reachable: false, errorCode: "secret_mismatch" }, "Secrets refused"],
    ["reachable", READING, "Reachable"],
    ["program 75 days (warning)", { ...READING, programAgeDays: 75, programState: "warn" as const }, "Update soon"],
    ["program 90 days (still a warning)", { ...READING, programAgeDays: 90, programState: "warn" as const }, "Update soon"],
    ["program 91 days (too old)", { ...READING, programAgeDays: 91, programState: "too_old" as const }, "Too old"],
    ["a second instance refused", { ...READING, instanceOk: false }, "Second copy refused"],
  ])("%s", (_n, reading, badge) => {
    render(<SignalBridgeRow laneId="AA" view={bridge({ reading })} />);
    expect(screen.getByText(badge)).toBeTruthy();
  });
  it("the sentences for 75, 91 days and a second copy are the fixed ones", () => {
    expect(bridgeStateOf({ phase: "secrets_created", reading: { ...READING, programState: "warn" } }).lines).toEqual(["Update the Signal bridge within two weeks."]);
    expect(bridgeStateOf({ phase: "secrets_created", reading: { ...READING, programState: "too_old" } }).lines[0]).toContain("too old");
    expect(bridgeStateOf({ phase: "secrets_created", reading: { ...READING, instanceOk: false } }).lines[0]).toContain("second copy");
  });
  it("without a fresh step-up the buttons give way to a link to the authenticator page", () => {
    render(<SignalBridgeRow laneId="AA" view={bridge({ phase: "no_secrets", stepUpFresh: false })} />);
    expect(screen.queryByRole("button", { name: "Create secrets" })).toBeNull();
    expect(screen.getByTestId("signal-bridge-step-up").querySelector("a")?.getAttribute("href")).toContain("/mfa?reauth=1");
  });
});

describe("Signal bridge card: the secrets are shown once", () => {
  it("Create shows both values beside the variable names and the reminders; they are in no storage; a re-render of the server's view shows none", async () => {
    const created = vi.fn<(u: string, init?: RequestInit) => Promise<Response>>(async () => json(200, { state: "created", to: TO, from: FROM }));
    vi.stubGlobal("fetch", created);
    const view = bridge({ phase: "no_secrets", createdAt: null });
    const { rerender } = render(<SignalBridgeRow laneId="AA" view={view} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create secrets" })));
    expect(screen.getByTestId("signal-secret-value-to").textContent).toBe(TO);
    expect(screen.getByTestId("signal-secret-value-from").textContent).toBe(FROM);
    expect(screen.getByTestId("signal-secret-name-to").textContent).toBe("SIGNAL_LANE_AA_TO_BRIDGE");
    const reminders = screen.getByTestId("signal-secrets-reminders").textContent ?? "";
    for (const w of ["SIGNAL_LANES", "nowhere else", "Seal", "Deploy"]) expect(reminders).toContain(w);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("CANARY");
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("CANARY");
    expect(document.cookie).not.toContain("CANARY");
    const init = created.mock.calls[0]?.[1] as RequestInit;
    expect(init.cache).toBe("no-store");
    expect(String(created.mock.calls[0]?.[0])).not.toContain("CANARY");
    // a fresh mount (a reload) has only "Secrets created"
    cleanup();
    render(<SignalBridgeRow laneId="AA" view={bridge()} />);
    expect(textOfPage()).not.toContain("CANARY");
    void rerender;
  });
  it("a refusal shows a fixed sentence and no value", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(403, { error: "step_up_required" })));
    render(<SignalBridgeRow laneId="AA" view={bridge({ phase: "no_secrets", createdAt: null })} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create secrets" })));
    expect(textOfPage()).toContain("authenticator");
    expect(textOfPage()).not.toContain("CANARY");
  });
  it("Check now shows the reading line", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { state: "checked", reading: READING })));
    render(<SignalBridgeRow laneId="AA" view={bridge()} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Check now" })));
    expect(screen.getByText("Reachable")).toBeTruthy();
    expect(screen.getByTestId("signal-bridge-reading").textContent).toContain("Program 1.0.0, 10 days old");
  });
  it("Remove asks first, then posts remove", async () => {
    const f = vi.fn<(u: string, init?: RequestInit) => Promise<Response>>(async () => json(200, { state: "removed" }));
    vi.stubGlobal("fetch", f);
    render(<SignalBridgeRow laneId="AA" view={bridge()} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(f).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(within(screen.getByTestId("signal-bridge-remove-confirm")).getByRole("button", { name: "Remove" })));
    expect(JSON.parse(String((f.mock.calls[0]?.[1] as RequestInit).body))).toEqual({ action: "remove" });
  });
});

describe("Your Signal card: every state", () => {
  it("not linked", () => {
    render(<YourSignalRow laneId="AA" view={yours()} />);
    expect(screen.getAllByText("Not linked").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Link your Signal" })).toBeTruthy();
  });
  it("linked: only the two-digit hint is shown", () => {
    render(<YourSignalRow laneId="AA" view={yours({ mine: [{ id: "c1", state: "linked", numberHint: "42", linkedAt: "2026-12-05T10:00:00.000Z" }], atLimit: true })} />);
    expect(screen.getByText("Linked as the Signal account ending in 42")).toBeTruthy();
    expect(screen.getByText("Linked")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link your Signal" })).toBeNull();
  });
  it("unlinked from the phone: says so and offers to link again", () => {
    render(<YourSignalRow laneId="AA" view={yours({ mine: [{ id: "c1", state: "unlinked_from_phone", numberHint: "42", linkedAt: null }], atLimit: true })} />);
    expect(screen.getByText("Unlinked from your phone")).toBeTruthy();
    expect(screen.getByTestId("signal-your-unlinked")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link your Signal" })).toBeTruthy();
  });
  it("the account limit: no link button, the fixed sentence", () => {
    render(<YourSignalRow laneId="AA" view={yours({ atLimit: true })} />);
    expect(screen.getByTestId("signal-your-limit").textContent).toContain("as many Signal accounts");
    expect(screen.queryByRole("button", { name: "Link your Signal" })).toBeNull();
  });
  it("paused company, and a role that may not link (with the administrators' health counts only)", () => {
    render(<YourSignalRow laneId="AA" view={yours({ paused: true })} />);
    expect(screen.getByText("Signal is paused for this company.")).toBeTruthy();
    cleanup();
    render(<YourSignalRow laneId="AA" view={yours({ mayLink: false, health: { total: 3, needAttention: 1 } })} />);
    expect(screen.getByText(/Health only/)).toBeTruthy();
    expect(screen.getByTestId("signal-your-health").textContent).toBe("3 Signal connections in this company, 1 needs attention.");
    expect(screen.queryByRole("button", { name: "Link your Signal" })).toBeNull();
  });
  it("without a fresh step-up: a link to the authenticator page instead of the button", () => {
    render(<YourSignalRow laneId="AA" view={yours({ stepUpFresh: false })} />);
    expect(screen.getByTestId("signal-your-step-up")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link your Signal" })).toBeNull();
  });
  it("Disconnect asks first, then posts disconnect with the connection id", async () => {
    const f = vi.fn<(u: string, init?: RequestInit) => Promise<Response>>(async () => json(200, { state: "disconnected" }));
    vi.stubGlobal("fetch", f);
    render(<YourSignalRow laneId="AA" view={yours({ mine: [{ id: "c1", state: "linked", numberHint: "42", linkedAt: null }], atLimit: true })} />);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(f).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(within(screen.getByTestId("signal-disconnect-confirm")).getByRole("button", { name: "Disconnect" })));
    expect(JSON.parse(String((f.mock.calls[0]?.[1] as RequestInit).body))).toEqual({ action: "disconnect", connection_id: "c1" });
    expect(textOfPage()).toContain("Nichols Portal");
  });
  it("a D-23 refusal and a bridge that cannot be reached show their fixed sentences", async () => {
    for (const [code, text] of [["account_in_use", "linked to another company"], ["bridge_unreachable", "cannot be reached"]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => json(409, { error: code })));
      render(<YourSignalRow laneId="AA" view={yours()} />);
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Link your Signal" })));
      expect(textOfPage()).toContain(text);
      cleanup();
    }
  });
});

describe("linking: the QR, the polling and the link address canary", () => {
  it("shows the picture, never the address, polls every 2 s, and says Linked with the hint", async () => {
    vi.useFakeTimers();
    const f = vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(200, { state: "started", connection_id: "c1", attempt_id: "a1", link_uri: URI, expires_at: "2026-12-09T15:03:00.000Z" });
      return json(200, f.mock.calls.length > 3 ? { state: "linked", number_hint: "42" } : { state: "waiting" });
    });
    vi.stubGlobal("fetch", f);
    const { container } = render(<YourSignalRow laneId="AA" view={yours()} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Link your Signal" })));
    expect(screen.getByTestId("signal-qr")).toBeTruthy();
    expect(screen.getByTestId("signal-link-on-phone").textContent).toContain("open the portal on a computer");
    expect(container.innerHTML).not.toContain("CANARY");
    expect(container.innerHTML).not.toContain("sgnl");
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("CANARY");
    await act(async () => void (await vi.advanceTimersByTimeAsync(POLL_MS)));
    expect(String(f.mock.calls[1]?.[0])).toContain("connection=c1&attempt=a1");
    await act(async () => void (await vi.advanceTimersByTimeAsync(POLL_MS * 3)));
    expect(textOfPage()).toContain("Linked as the Signal account ending in 42");
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByTestId("signal-qr")).toBeNull();
  });
  it("expires after 3 minutes with Try again, cancels on the server and drops the picture", async () => {
    vi.useFakeTimers();
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "POST" ? json(200, { state: "started", connection_id: "c1", attempt_id: "a1", link_uri: URI, expires_at: "x" }) : json(200, { state: "waiting" })));
    vi.stubGlobal("fetch", f);
    render(<YourSignalRow laneId="AA" view={yours()} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Link your Signal" })));
    await act(async () => void (await vi.advanceTimersByTimeAsync(POLL_MAX_MS + POLL_MS)));
    expect(screen.queryByTestId("signal-qr")).toBeNull();
    expect(textOfPage()).toContain("The code expired. Try again.");
    const posts = f.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "POST").map((c) => JSON.parse(String((c[1] as RequestInit).body)).action);
    expect(posts).toEqual(["start", "cancel"]);
    expect(screen.getByRole("button", { name: "Link your Signal" })).toBeTruthy();
  });
  it("Cancel drops the picture and tells the server", async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) => json(200, init?.method === "POST" ? { state: "started", connection_id: "c1", attempt_id: "a1", link_uri: URI, expires_at: "x" } : { state: "waiting" }));
    vi.stubGlobal("fetch", f);
    render(<YourSignalRow laneId="AA" view={yours()} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Link your Signal" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    expect(screen.queryByTestId("signal-qr")).toBeNull();
    expect(textOfPage()).toContain("Link cancelled.");
  });
  it("on a phone (touch, under 768 px) the card says to open the portal on a computer", () => {
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
    Object.defineProperty(window, "innerWidth", { value: 375, configurable: true });
    render(<YourSignalRow laneId="AA" view={yours()} />);
    expect(screen.getByTestId("signal-link-phone-notice").textContent).toContain("open the portal on a computer");
    Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
    Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
  });
});

describe("the QR picture", () => {
  it("is an svg that carries no part of the address in text or attributes", () => {
    const { container } = render(<SignalQr uri={URI} />);
    expect(container.querySelector("svg")?.getAttribute("role")).toBe("img");
    expect(container.innerHTML).not.toContain("CANARY");
    expect(qrPath(URI)?.d.length).toBeGreaterThan(100);
  });
});

describe("the section", () => {
  it("shows the bridge card only when the loader gave one, and Your Signal when it did", () => {
    render(<SignalRows laneId="AA" bridge={null} yours={yours()} />);
    expect(screen.queryByText("Signal bridge")).toBeNull();
    expect(screen.getByText("Your Signal")).toBeTruthy();
    cleanup();
    render(<SignalRows laneId="AA" bridge={bridge()} yours={yours()} />);
    expect(screen.getByText("Signal bridge")).toBeTruthy();
  });
  it("shows nothing when neither is given", () => {
    const { container } = render(<SignalRows laneId="AA" bridge={null} yours={null} />);
    expect(container.textContent).toBe("");
  });
});
