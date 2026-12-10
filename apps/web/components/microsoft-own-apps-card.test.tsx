// @vitest-environment jsdom
// T-403: the card "This company's Microsoft apps": not drawn without a view, the Application ID and the stored/not stored line, the step-up link, the secret field (password, cleared at once, never shown),
// fixed sentences. Mocks only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const nav = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
const actions = vi.hoisted(() => ({ saveMicrosoftAppSecret: vi.fn() }));
vi.mock("@/app/[laneId]/microsoft-app-actions", () => actions);

import { ConnectionsSection } from "./connections-section";
import type { OwnAppsView } from "@/lib/microsoft-own-apps";

afterEach(() => {
  cleanup();
  actions.saveMicrosoftAppSecret.mockReset();
  nav.refresh.mockClear();
});
const SECRET = "fake-secret-CANARY-2";
const MAIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TEAMS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const view = (over: Partial<OwnAppsView> = {}): OwnAppsView => ({
  laneId: "NL",
  stepUpFresh: true,
  apps: [
    { kind: "microsoft", label: "Mail and calendar app", applicationId: MAIL, secretSetAt: "2026-12-10T15:00:00.000Z" },
    { kind: "teams", label: "Teams app", applicationId: TEAMS, secretSetAt: null },
  ],
  ...over,
});
const draw = (v: OwnAppsView | null) => render(<ConnectionsSection laneId="NL" google={null} microsoft={null} teams={null} ownApps={v} quickbooks={null} composio={null} />);

describe("the card", () => {
  it("is not drawn without a view", () => {
    draw(null);
    expect(screen.queryByTestId("own-microsoft-apps")).toBeNull();
    expect(document.body.textContent).not.toContain("This company's Microsoft apps");
  });
  it("shows each app's Application ID and whether a secret is stored (with the date), never a value", () => {
    draw(view());
    expect(screen.getByRole("heading", { name: "This company's Microsoft apps" })).toBeTruthy();
    expect(screen.getByTestId("own-app-id-microsoft").textContent).toBe(MAIL);
    expect(screen.getByTestId("own-app-id-teams").textContent).toBe(TEAMS);
    expect(screen.getByTestId("own-app-status-microsoft").textContent).toMatch(/^Secret stored on .+ ET$/);
    expect(screen.getByTestId("own-app-status-teams").textContent).toBe("No secret yet");
    expect(screen.getByRole("button", { name: "Replace secret" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enter secret" })).toBeTruthy();
  });
  it("an unreadable status says so", () => {
    draw(view({ unavailable: true, apps: [{ kind: "microsoft", label: "Mail and calendar app", applicationId: MAIL, secretSetAt: null }] }));
    expect(screen.getByTestId("own-app-status-microsoft").textContent).toBe("Status unavailable");
  });
  it("without a fresh step-up the form is not offered: a link to the authenticator page comes back to Settings", () => {
    draw(view({ stepUpFresh: false }));
    fireEvent.click(screen.getAllByRole("button", { name: "Enter secret" })[0] as HTMLElement);
    expect(screen.queryByLabelText(/Client secret/)).toBeNull();
    expect(screen.getByRole("link", { name: /confirm with your authenticator code/i }).getAttribute("href")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/NL/settings")}`);
  });
  it("enters a secret: it goes to the action once with the lane and kind, the field is cleared at once, the sentence is the fixed one and the secret is nowhere on the page", async () => {
    actions.saveMicrosoftAppSecret.mockResolvedValue({ ok: true, code: "saved", message: "ignored by the page" });
    draw(view());
    fireEvent.click(screen.getByRole("button", { name: "Enter secret" }));
    const field = screen.getByLabelText(/Client secret of the teams app/i) as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field.getAttribute("autocomplete")).toBe("off");
    expect(field.maxLength).toBe(256);
    fireEvent.change(field, { target: { value: SECRET } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await waitFor(() => expect(actions.saveMicrosoftAppSecret).toHaveBeenCalledWith("NL", "teams", SECRET));
    await waitFor(() => expect(within(screen.getByTestId("own-app-actions-teams")).getByRole("status").textContent).toContain("The secret was stored"));
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(nav.refresh).toHaveBeenCalled();
  });
  it("a refusal shows its fixed sentence; text from the server is never shown", async () => {
    actions.saveMicrosoftAppSecret.mockResolvedValue({ ok: false, code: "invalid", message: `server said ${SECRET}` });
    draw(view());
    fireEvent.click(screen.getByRole("button", { name: "Enter secret" }));
    const field = screen.getByLabelText(/Client secret/i) as HTMLInputElement;
    fireEvent.change(field, { target: { value: SECRET } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await waitFor(() => expect(within(screen.getByTestId("own-app-actions-teams")).getByRole("status").textContent).toContain("does not look right"));
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(nav.refresh).not.toHaveBeenCalled();
  });
  it("a thrown action gives the fixed 'try again' sentence", async () => {
    actions.saveMicrosoftAppSecret.mockRejectedValue(new Error(`boom ${SECRET}`));
    draw(view());
    fireEvent.click(screen.getByRole("button", { name: "Enter secret" }));
    const field = screen.getByLabelText(/Client secret/i) as HTMLInputElement;
    fireEvent.change(field, { target: { value: SECRET } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await waitFor(() => expect(within(screen.getByTestId("own-app-actions-teams")).getByRole("status").textContent).toContain("try again"));
    expect(document.body.innerHTML).not.toContain(SECRET);
  });
});
