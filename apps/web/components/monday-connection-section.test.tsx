// @vitest-environment jsdom
// T-378: the "Monday.com" row of Settings -> Connections: not connected, connected, the step-up link, the token field (password, cleared at once, never shown), fixed sentences, disconnect confirm. Mocks only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const nav = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
const actions = vi.hoisted(() => ({ connectMondayToken: vi.fn(), checkMondayNow: vi.fn(), disconnectMondayToken: vi.fn() }));
vi.mock("@/app/[laneId]/monday-actions", () => actions);

import { ConnectionsSection } from "./connections-section";
import type { MondaySectionView } from "@/lib/monday-connection";

afterEach(() => {
  cleanup();
  Object.values(actions).forEach((f) => f.mockReset());
  nav.refresh.mockClear();
});
const CONN = "00000000-0000-4000-8000-0000000000c1";
const CANARY = "CANARY_MONDAY_TOKEN_" + "y".repeat(24);
const view = (over: Partial<MondaySectionView> = {}): MondaySectionView => ({ state: "not_connected", connectionId: null, userName: null, accountSlug: null, lastCheckAt: null, stepUpFresh: true, ...over });
const draw = (m: MondaySectionView | null) => render(<ConnectionsSection laneId="PKG" google={null} microsoft={null} teams={null} monday={m} quickbooks={null} composio={null} />);

describe("the Monday row", () => {
  it("is not drawn without a view", () => {
    draw(null);
    expect(screen.queryByTestId("monday-connection")).toBeNull();
  });
  it("not connected: Connect Monday, then a password field only after a fresh step-up", () => {
    draw(view({ stepUpFresh: false }));
    fireEvent.click(screen.getByRole("button", { name: "Connect Monday" }));
    expect(screen.queryByLabelText("Monday API token")).toBeNull();
    expect(screen.getByRole("link", { name: /confirm with your authenticator code/i }).getAttribute("href")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/PKG/settings")}`);
  });
  it("connects: the token goes to the action once, the field is cleared at once and the sentence is the fixed one", async () => {
    actions.connectMondayToken.mockResolvedValue({ ok: true, code: "connected", message: "ignored by the page" });
    draw(view());
    fireEvent.click(screen.getByRole("button", { name: "Connect Monday" }));
    const field = screen.getByLabelText("Monday API token") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    fireEvent.change(field, { target: { value: CANARY } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await waitFor(() => expect(actions.connectMondayToken).toHaveBeenCalledWith("PKG", CANARY, false));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Monday is connected"));
    expect(document.body.innerHTML).not.toContain(CANARY);
    expect(nav.refresh).toHaveBeenCalled();
  });
  it("a refusal shows its fixed sentence and keeps the form; the page never shows a message from the server", async () => {
    actions.connectMondayToken.mockResolvedValue({ ok: false, code: "rejected", message: `Monday said ${CANARY}` });
    draw(view());
    fireEvent.click(screen.getByRole("button", { name: "Connect Monday" }));
    const field = screen.getByLabelText("Monday API token") as HTMLInputElement;
    fireEvent.change(field, { target: { value: CANARY } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Monday refused this token"));
    expect(document.body.innerHTML).not.toContain(CANARY);
    expect(nav.refresh).not.toHaveBeenCalled();
  });
  it("connected: shows the Monday user and account, Check now, Replace token and a confirmed local Disconnect", async () => {
    actions.checkMondayNow.mockResolvedValue({ ok: true, code: "checked" });
    actions.disconnectMondayToken.mockResolvedValue({ ok: true, code: "disconnected" });
    draw(view({ state: "connected", connectionId: CONN, userName: "Synthetic User", accountSlug: "acme", lastCheckAt: "2026-12-07T15:00:00.000Z" }));
    expect(screen.getByTestId("monday-connection").textContent).toContain("Connected as Synthetic User · account acme");
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(actions.checkMondayNow).toHaveBeenCalledWith("PKG"));
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(actions.disconnectMondayToken).not.toHaveBeenCalled();
    expect(screen.getByTestId("monday-disconnect-confirm").textContent).toContain("Nothing is sent to Monday");
    fireEvent.click(screen.getAllByRole("button", { name: "Disconnect" })[1] as HTMLElement);
    await waitFor(() => expect(actions.disconnectMondayToken).toHaveBeenCalledWith("PKG", CONN));
  });
  it("a row that needs a new token offers Replace token and says why", () => {
    draw(view({ state: "reconnect_required", connectionId: CONN }));
    expect(screen.getByText("Reconnect needed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace token" })).toBeTruthy();
    expect(screen.getByTestId("monday-connection").textContent).toContain("Monday needs a new token");
  });
});
