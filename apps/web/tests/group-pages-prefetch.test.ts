// T-325 acceptance 4 (the style of tests/group-messages-prefetch.test.ts): a link prefetch of /group/inbox or /group/finance reads nothing. The page function starts no read until the group's own access check has
// answered; the access check awaits the request (`connection()`), so a prefetch gets only the page's `loading.tsx` shell, and these pages call no external service at all (their reads are the database reads of
// the company pages: a prefetch costs ZERO of them, a real open costs the same reads the company page makes, once per company).
import { describe, expect, it, vi } from "vitest";

const readInbox = vi.fn(() => ({ filter: "all", waiting: false, pageSize: 50, now: new Date(), results: [] }));
const readFinancePage = vi.fn(() => ({ period: "mtd", results: [] }));
let release: (g: unknown) => void = () => undefined;
vi.mock("@/lib/group-page", () => ({ loadGroup: () => new Promise((resolve) => (release = resolve)) }));
vi.mock("@/lib/group-home", () => ({ readInbox, readFinancePage }));
vi.mock("@/components/group-inbox-page", () => ({ GroupInbox: () => null }));
vi.mock("@/components/group-finance-page", () => ({ GroupFinanceBody: () => null }));

describe("group Inbox and Finance: a link prefetch reads nothing", () => {
  it.each([
    ["inbox", () => import("@/app/group/inbox/page"), readInbox],
    ["finance", () => import("@/app/group/finance/page"), readFinancePage],
  ] as const)("%s: with the access check still pending no reader is called; it is called once, with the verified group, after the check has answered", async (_name, load, reader) => {
    const { default: Page } = await load();
    const pending = (Page as (p: unknown) => Promise<unknown>)({ searchParams: Promise.resolve({}) });
    await new Promise((r) => setTimeout(r, 30));
    expect(reader).not.toHaveBeenCalled();
    const group = { name: "Group", members: [] };
    release(group);
    await pending;
    expect(reader).toHaveBeenCalledTimes(1);
    expect((reader.mock.calls[0] as unknown[])[0]).toBe(group);
  });

  it("the menu and tab links are ordinary links (prefetchable), and the rows of the Inbox list are not (opening a message reads it live; a list must not read 50)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const row = readFileSync(join(__dirname, "..", "components/inbox-row.tsx"), "utf8");
    expect(row).toMatch(/prefetch=\{false\}/);
    const shell = readFileSync(join(__dirname, "../../../packages/ui/src/components/app-shell.tsx"), "utf8");
    expect(shell).not.toMatch(/prefetch=\{false\}/);
  });
});
