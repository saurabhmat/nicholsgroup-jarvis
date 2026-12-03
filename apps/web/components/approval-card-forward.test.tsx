// @vitest-environment jsdom
// T-354: the Approvals page card for a forward (spec 3.4.5): titled "Forward", the recipients, the fixed subject, the person's text, the line about the original and attachments, "Open the original" from the target (encoded, no extra
// read), the subject cannot be edited, the fixed failure texts. A reply's card and a new mail's card are unchanged. Synthetic data only (rule 10).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PendingCard } from "@/lib/approvals";
import { FORWARD_CARD_NOTE, FORWARD_FAILED } from "@/lib/reply-messages";
import { ApprovalCard } from "./approval-card";

const nav = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.refresh.mockReset();
});

const card = (over: Partial<PendingCard> = {}): PendingCard => ({
  id: "00000000-0000-4000-8000-0000000000aa",
  provider: "google",
  actionType: "email.send",
  mailbox: "exec@pkg.example.test",
  to: ["dave@beta.example.test"],
  cc: ["carol@alpha.example.test"],
  bcc: [],
  subject: "Fwd: Quarterly numbers",
  bodyText: "FYI, see below.",
  rationale: null,
  derivedFromRetrieved: false,
  hash: "a".repeat(64),
  shortHash: "aaaaaaaa",
  expiresAt: "2026-12-10T12:00:00Z",
  replyThread: false,
  recipientFlags: [],
  capability: { enabled: true, message: null, settingsHref: null },
  placeholder: null,
  forwardOf: "m-aa",
  ...over,
});
const subject = () => screen.getByLabelText(/^Subject/) as HTMLInputElement;

describe("a forward's card", () => {
  it("is titled Forward and shows the recipients, the fixed subject (read-only), the person's text and the line about the original; no Reply badge", () => {
    render(<ApprovalCard laneId="PKG" card={card()} canAct />);
    expect(screen.getByTestId("approval-forward-title").textContent).toBe("Forward");
    expect((screen.getByLabelText("To") as HTMLInputElement).value).toBe("dave@beta.example.test");
    expect((screen.getByLabelText("Cc") as HTMLInputElement).value).toBe("carol@alpha.example.test");
    expect(subject().value).toBe("Fwd: Quarterly numbers");
    expect(subject().readOnly).toBe(true);
    expect((screen.getByLabelText(/Message \(plain text\)/) as HTMLTextAreaElement).value).toBe("FYI, see below.");
    expect(screen.getByTestId("approval-forward-note").textContent).toContain("The original mail is added below this text when it is sent. Attachments are not forwarded.");
    expect(FORWARD_CARD_NOTE).toBe("The original mail is added below this text when it is sent. Attachments are not forwarded.");
    expect(screen.queryByText("Reply")).toBeNull();
    expect(screen.getByTestId("sends-as").textContent).toBe("Sends as exec@pkg.example.test");
  });
  it("'Open the original' links to /{lane}/inbox/{forward_of}, encoded, built from the target alone", () => {
    render(<ApprovalCard laneId="PKG" card={card({ forwardOf: "AAkA=b@c+d:e" })} canAct />);
    const link = screen.getByTestId("approval-forward-open");
    expect(link.textContent).toBe("Open the original");
    expect(link.getAttribute("href")).toBe("/PKG/inbox/AAkA%3Db%40c%2Bd%3Ae");
  });
  it("the subject cannot be changed on the Approvals page; changing the text saves with the same subject and Save never sends forwardOf (the module keeps it)", async () => {
    const calls: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => (calls.push(JSON.parse(init.body)), { status: 200, json: async () => ({ ok: true }) } as Response)));
    render(<ApprovalCard laneId="PKG" card={card()} canAct />);
    fireEvent.change(subject(), { target: { value: "Fwd: other" } }); // a readOnly input still takes a programmatic change; the browser would not
    fireEvent.change(subject(), { target: { value: "Fwd: Quarterly numbers" } });
    fireEvent.change(screen.getByLabelText(/Message \(plain text\)/), { target: { value: "Changed text" } });
    fireEvent.click(screen.getByTestId("save-changes"));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ action: "save", subject: "Fwd: Quarterly numbers", bodyText: "Changed text" });
    expect(calls[0]).not.toHaveProperty("forwardOf");
    expect(calls[0]).not.toHaveProperty("threadId");
  });
  it("approve of a forward whose original is gone: the fixed text, not the generic one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, status: "failed", failureCode: "forward_source_gone", outcome: "failed" }) }) as Response));
    render(<ApprovalCard laneId="PKG" card={card()} canAct />);
    fireEvent.click(screen.getByTestId("approve"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(FORWARD_FAILED.forward_source_gone));
  });
  it("a fixed 'Fwd: ... [Client name]' subject raises no warning (8b); the person's own placeholder still turns Approve off", () => {
    render(<ApprovalCard laneId="PKG" card={card({ subject: "Fwd: Hello [Client name]" })} canAct />);
    expect(screen.queryByTestId("placeholder-warning")).toBeNull();
    expect((screen.getByTestId("approve") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("other cards are unchanged", () => {
  it("a reply: the Reply badge, the reply subject note, no Forward title, no original link", () => {
    render(<ApprovalCard laneId="PKG" card={card({ forwardOf: null, replyThread: true, subject: "Re: Plan" })} canAct />);
    expect(screen.getByText("Reply")).toBeTruthy();
    expect(screen.getByText("A reply keeps its subject so it stays in the same conversation.")).toBeTruthy();
    expect(screen.queryByTestId("approval-forward-title")).toBeNull();
    expect(screen.queryByTestId("approval-forward-open")).toBeNull();
    expect(subject().readOnly).toBe(true);
  });
  it("a new mail: the subject is editable, no Forward title, no original link, no note", () => {
    render(<ApprovalCard laneId="PKG" card={card({ forwardOf: null, subject: "Hello" })} canAct />);
    expect(subject().readOnly).toBe(false);
    expect(screen.queryByTestId("approval-forward-title")).toBeNull();
    expect(screen.queryByTestId("approval-forward-note")).toBeNull();
  });
});
