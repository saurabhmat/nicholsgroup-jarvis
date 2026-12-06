// @vitest-environment jsdom
// T-374 (D-116): the company's own Reply slot drawn in the GROUP Mail pane. The offer is the company's (role, Approvals shown, policy, Microsoft grant) and is asked for the MEMBER's code; the one extra input, `mailBase`, only says where
// the step-up comes back to. Without it the company's output is as before. The step-up return and the "is this my mail" test for the group form, with hostile values refused where the step-up consumes them. Fakes only.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError, safeNextPath } from "@nichols/core/auth";
import { groupPathAllowed } from "@nichols/ui";
import { resolveServer } from "@/tests/resolve-server";

const m = vi.hoisted(() => ({ role: "ok" as "ok" | "forbidden", roleCodes: [] as string[], gateCodes: [] as string[], visible: true, composeProps: [] as Record<string, unknown>[] }));
vi.mock("@/lib/guards", () => ({
  guards: async () => ({
    requireRole: async (code: string) => {
      m.roleCodes.push(code);
      if (m.role === "forbidden") throw new AuthError("forbidden");
      return { session: { userId: "u1" }, client: {} };
    },
  }),
}));
vi.mock("@/lib/lane-modules", () => ({
  laneGate: async (code: string) => (m.gateCodes.push(code), { limited: false, visible: () => m.visible }),
  emailWriteAllowed: async () => true,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/x", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./mail-compose", async (orig) => ({
  ...(await orig<typeof import("./mail-compose")>()),
  MailCompose: (p: Record<string, unknown>) => (m.composeProps.push(p), <div data-testid="mail-compose-stub" />),
}));

import { ComposeSlot } from "./compose-slot";
import { isMyMailPath } from "./mail-compose";
import { mailStepUpHref } from "@/lib/reply-client";

const msg = { connectionId: "c1", meta: { messageId: "m1", provider: "google", threadId: "t1", fromAddress: "alice@alpha.example.test", toAddresses: ["me@alpha.example.test"], ccAddresses: [], mailbox: "me@alpha.example.test" } } as never;
const draw = async (props: Record<string, unknown>) => render((await resolveServer(await ComposeSlot({ laneId: "AA", msg, initialMode: null, ...props } as never))) as never);

beforeEach(() => {
  m.role = "ok";
  m.visible = true;
  m.roleCodes.length = 0;
  m.gateCodes.length = 0;
  m.composeProps.length = 0;
});
afterEach(cleanup);

describe("ComposeSlot in the group pane", () => {
  it("asks the company's own checks for the member's code and passes mailBase on to the composer", async () => {
    await draw({ mailBase: "/group/inbox/AA" });
    expect(screen.getByTestId("mail-compose-stub")).toBeTruthy();
    expect(m.roleCodes).toEqual(["AA"]);
    expect(m.gateCodes).toEqual(["AA"]);
    expect(m.composeProps[0]).toMatchObject({ laneId: "AA", messageId: "m1", mailBase: "/group/inbox/AA" });
  });
  it("without mailBase the composer gets exactly the company's props (no mailBase key)", async () => {
    await draw({});
    expect("mailBase" in (m.composeProps[0] ?? {})).toBe(false);
  });
  it("a role that cannot send: no buttons in the group pane, as in the company's", async () => {
    m.role = "forbidden";
    const { container } = await draw({ mailBase: "/group/inbox/AA" });
    expect(container.textContent).toBe("");
    expect(m.composeProps).toHaveLength(0);
  });
  it("a company that does not show Approvals: no buttons", async () => {
    m.visible = false;
    const { container } = await draw({ mailBase: "/group/inbox/AA" });
    expect(container.textContent).toBe("");
  });
});

describe("the composer's address for the group pane", () => {
  it("the company form is unchanged", () => {
    expect(mailStepUpHref("AA", "m 1", "reply")).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/AA/inbox/m%201?compose=reply")}`);
    expect(isMyMailPath("/AA/inbox/m1", "AA", "m1")).toBe(true);
    expect(isMyMailPath("/group/inbox/AA/m1", "AA", "m1")).toBe(false);
  });
  it("the step-up comes back to the same mail in the group pane with the composer open", () => {
    const href = mailStepUpHref("AA", "m 1", "forward", "/group/inbox/AA");
    expect(href).toBe(`/mfa?reauth=1&next=${encodeURIComponent("/group/inbox/AA/m%201?compose=forward")}`);
    const next = new URL(href, "http://x.test").searchParams.get("next");
    expect(safeNextPath(next)).toBe("/group/inbox/AA/m%201?compose=forward"); // the step-up's own validation keeps it, same origin path
  });
  it("a very long id falls back to the group pane's mail base, never a longer address", () => {
    const next = new URL(mailStepUpHref("AA", "x".repeat(600), "reply", "/group/inbox/AA"), "http://x.test").searchParams.get("next");
    expect(next).toBe("/group/inbox/AA");
  });
  it("the pane knows its own mail only at the exact group address", () => {
    const base = "/group/inbox/AA";
    expect(isMyMailPath("/group/inbox/AA/m1", "AA", "m1", base)).toBe(true);
    expect(isMyMailPath("/group/inbox/AA/m%201?x=1", "AA", "m 1", base)).toBe(true);
    for (const p of ["/group/inbox/BB/m1", "/group/inbox/AA", "/group/inbox/AA/m1/x", "/AA/inbox/m1", "/group/inbox/AA/m2", "/group/inbox/m1", "/x/group/inbox/AA/m1"]) expect(isMyMailPath(p, "AA", "m1", base)).toBe(false);
  });
  it.each(["https://evil.example/x", "//evil.example/group/inbox/AA/m1", "/\\evil.example", "/group/inbox/AA/m1\n", "javascript:alert(1)"])("a hostile return target %j is refused by the step-up's own check", (bad) => {
    expect(safeNextPath(bad)).toBe("/");
  });
  it("the group address the step-up returns to is the one exact form: extra segments, encoded slashes and an odd code are not group addresses", () => {
    expect(groupPathAllowed("/group/inbox/AA/m1")).toBe(true);
    for (const p of ["/group/inbox/AA/m1/x", "/group/inbox/AA/a%2Fb/c", "/group/inbox/a%2Fa/m1", "/group/inbox/../m1", "/group/inbox/AA/..", "/group/inbox//m1"]) expect(groupPathAllowed(p)).toBe(false);
  });
});
