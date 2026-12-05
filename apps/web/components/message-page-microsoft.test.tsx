// @vitest-environment jsdom
// T-260: the message page for a Microsoft row. The body is read through the facade with the signed-in user's id (the owner check) and the row's own connection;
// texts name the row's provider ("Outlook", "Microsoft"); a Google row keeps its wording (message-page.test.tsx, unchanged).
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveServer } from "@/tests/resolve-server";

const USER = "00000000-0000-4000-8000-0000000000a1";
const m = vi.hoisted(() => ({ ref: null as unknown, facade: vi.fn(async (...args: unknown[]) => (void args, { text: "Synthetic body", truncated: false })) }));
vi.mock("@/lib/lane-page", () => ({ loadLane: async () => ({ laneId: "PKG", name: "Pub K Group", lanes: [] }) }));
vi.mock("@/lib/guards", () => ({ guards: async () => ({ requireLane: async () => ({ session: { userId: USER } }) }) }));
vi.mock("@/lib/timed", () => ({ timed: async <T,>(_n: string, f: () => Promise<T>) => f() }));
vi.mock("@/lib/inbox", async (orig) => ({ ...(await orig<typeof import("@/lib/inbox")>()), messageRefFor: async () => m.ref }));
vi.mock("@nichols/connectors/facade", () => ({ readBody: m.facade }));
vi.mock("next/navigation", () => ({ usePathname: () => "/PKG/inbox/m1", useRouter: () => ({ back: vi.fn() }), unstable_rethrow: (e: unknown) => { if (typeof e === "object" && e !== null && "digest" in e) throw e; } }));

import { MessagePage } from "./message-page";

afterEach(() => {
  cleanup();
  m.facade.mockReset();
  m.facade.mockResolvedValue({ text: "Synthetic body", truncated: false });
});
const OUTLOOK = "https://outlook.office365.com/owa/?ItemID=ms-1&exvsurl=1&viewmodel=ReadMessageItem";
const meta = (over: Record<string, unknown> = {}) => ({ messageId: "m1", fromName: "Ann", fromAddress: "ann@acme.example.test", to: ["robert@pubkgroup.example.test"], cc: [], subject: "Capture plan", receivedAt: "2026-11-20T15:00:00Z", mailbox: "robert@pubkgroup.example.test", gmailUrl: null, provider: "microsoft", openUrl: OUTLOOK, openLabel: "Open in Outlook", ...over });
const proved = (over: Record<string, unknown> = {}) => ({ meta: meta(over), connectionId: "conn-ms" });
const draw = async () => render((await resolveServer(await MessagePage({ params: Promise.resolve({ laneId: "PKG", messageId: "m1" }) }))) as never);

describe("MessagePage for a Microsoft row", () => {
  it("reads the body through the facade with the signed-in user's id, for the row's own connection", async () => {
    m.ref = proved({ messageId: "AAkALg=" });
    await draw();
    expect(m.facade).toHaveBeenCalledWith("PKG", "conn-ms", "AAkALg=", USER, "html");
  });

  it("shows 'Open in Outlook' from the row's link and the mailbox with its provider, and no Gmail wording", async () => {
    m.ref = proved();
    m.facade.mockResolvedValue({ text: "Synthetic body", truncated: true });
    await draw();
    const link = screen.getByRole("link", { name: "Open in Outlook" });
    expect(link.getAttribute("href")).toBe(OUTLOOK);
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("Outlook · robert@pubkgroup.example.test", { selector: "dd" })).toBeTruthy();
    expect(screen.getByText(/open it in Outlook to read the rest/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Gmail|Google/);
  });

  it("an unreadable body names Microsoft and Outlook, never Google or Gmail; no link means none shown", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    m.ref = proved({ openUrl: null });
    m.facade.mockRejectedValueOnce({ info: { kind: "reconnect_required" } });
    await draw();
    expect(screen.getByText("Microsoft needs to be reconnected in Settings → Connections.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Open in/ })).toBeNull();
    cleanup();
    m.ref = proved();
    m.facade.mockRejectedValueOnce({ info: { kind: "not_found" } });
    await draw();
    expect(screen.getByText("This message is no longer in Outlook")).toBeTruthy();
    cleanup();
    m.facade.mockRejectedValueOnce({ info: { kind: "upstream" } });
    await draw();
    expect(screen.getByText("Try again in a minute, or open it in Outlook.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Gmail|Google/);
    log.mockRestore();
  });
});
