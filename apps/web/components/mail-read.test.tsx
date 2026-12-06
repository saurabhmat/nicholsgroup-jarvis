// @vitest-environment jsdom
// T-373: the read part of the Mail pane (components/mail-read.tsx). Without `hrefs` it is the company pane's (those links are pinned by message-page.test.tsx); with `hrefs` Close, Back, Try again and Show pictures point where the
// caller says (the group view: under /group/inbox). `actions` is drawn in the header row; without it the pane has no Reply, Reply all or Forward. Fakes only.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveServer } from "@/tests/resolve-server";

const USER = "00000000-0000-4000-8000-0000000000a1";
const m = vi.hoisted(() => ({
  ref: null as unknown,
  facade: vi.fn(async (...args: unknown[]) => (void args, { text: "", truncated: false } as { text: string; truncated: boolean; contentType?: "text/plain" | "text/html" })),
  proof: null as null | (() => Promise<unknown>),
}));
vi.mock("@/lib/lane-page", () => ({ loadLane: async () => ({ laneId: "AA", name: "Alpha Co", lanes: [] }) }));
vi.mock("@/lib/guards", () => ({ guards: async () => ({ requireLane: async () => ({ session: { userId: USER } }) }) }));
vi.mock("@/lib/timed", () => ({ timed: async <T,>(_n: string, f: () => Promise<T>) => f() }));
vi.mock("@/lib/inbox", async (orig) => ({ ...(await orig<typeof import("@/lib/inbox")>()), messageRefFor: async () => (m.proof ? m.proof() : m.ref) }));
vi.mock("@nichols/connectors/facade", () => ({ readBody: m.facade }));
vi.mock("next/navigation", () => ({ usePathname: () => "/group/inbox/AA/m1", useRouter: () => ({ back: vi.fn() }), unstable_rethrow: (e: unknown) => { if (typeof e === "object" && e !== null && "digest" in e) throw e; } }));

import { MailRead, PROOF_LIMIT_MS } from "./mail-read";

beforeEach(() => {
  m.proof = null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  m.facade.mockReset();
  m.facade.mockResolvedValue({ text: "", truncated: false });
});
const proved = () => ({ meta: { messageId: "m1", fromName: "Ann", fromAddress: "ann@alpha.example.test", to: ["me@alpha.example.test"], cc: [], subject: "Plan", receivedAt: "2026-11-11T15:00:00Z", mailbox: "box@alpha.example.test", gmailUrl: null }, connectionId: "conn-1" });
const hrefs = ({ lane, messageId }: { lane: string; messageId: string }) => ({ listHref: "/group/inbox?filter=unread", selfHref: `/group/inbox/${lane}/${encodeURIComponent(messageId)}?filter=unread` });
const draw = async (props: { hrefs?: typeof hrefs; actions?: () => React.ReactNode } = {}, id = "m1") => {
  const tree = await resolveServer(await MailRead({ params: Promise.resolve({ laneId: "AA", messageId: id }), searchParams: Promise.resolve({}), ...props }));
  return render(tree as never);
};

describe("MailRead with the group's addresses (T-373)", () => {
  it("Close and Back return to the group's list with its query", async () => {
    m.ref = proved();
    await draw({ hrefs });
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/group/inbox?filter=unread");
    expect(screen.getByTestId("mail-pane-back").getAttribute("href")).toBe("/group/inbox?filter=unread");
  });

  it("Show pictures and a body's Try again point at the group's own address of the same mail", async () => {
    m.ref = proved();
    m.facade.mockResolvedValue({ text: '<p>Hi</p><img src="https://cdn.example.test/a.png">', truncated: false, contentType: "text/html" });
    await draw({ hrefs });
    expect(screen.getByTestId("message-show-pictures").getAttribute("href")).toBe("/group/inbox/AA/m1?filter=unread&pictures=1");
    cleanup();
    m.facade.mockResolvedValue({ text: "", truncated: false });
    m.facade.mockRejectedValue(new Error("boom"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await draw({ hrefs });
    expect(screen.getByTestId("message-body-retry").getAttribute("href")).toBe("/group/inbox/AA/m1?filter=unread");
  });

  it("a proof that takes too long ends in the quiet card whose Try again and Close are the group's", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    m.proof = () => new Promise(() => undefined);
    const pending = MailRead({ params: Promise.resolve({ laneId: "AA", messageId: "m1" }), searchParams: Promise.resolve({}), hrefs });
    await vi.advanceTimersByTimeAsync(PROOF_LIMIT_MS);
    render((await resolveServer(await pending)) as never);
    expect(screen.getByTestId("mail-pane-retry").getAttribute("href")).toBe("/group/inbox/AA/m1?filter=unread");
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/group/inbox?filter=unread");
    expect(m.facade).not.toHaveBeenCalled();
  });

  it("a mail that is not proved is the in-pane not-found text and no provider is called", async () => {
    m.ref = null;
    await draw({ hrefs });
    expect(screen.getByTestId("mail-not-found")).toBeTruthy();
    expect(m.facade).not.toHaveBeenCalled();
  });

  it("`actions` is drawn in the header row; without it there is no Reply, Reply all or Forward", async () => {
    m.ref = proved();
    await draw({ hrefs, actions: () => <a data-testid="x-action" href="/AA/inbox/m1">Open in Alpha Co</a> });
    expect(screen.getByTestId("x-action")).toBeTruthy();
    cleanup();
    await draw({ hrefs });
    expect(screen.queryByTestId("x-action")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Reply|Forward/);
  });
});

describe("MailRead without `hrefs` (the company's addresses)", () => {
  it("Close and Try again are under /{lane}/inbox", async () => {
    m.ref = proved();
    await draw();
    expect(screen.getByTestId("mail-pane-close").getAttribute("href")).toBe("/AA/inbox");
  });
});
