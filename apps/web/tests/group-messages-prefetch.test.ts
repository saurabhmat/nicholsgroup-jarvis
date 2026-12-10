// F5 (T-315): a link prefetch of /group/messages makes no Graph request. The page function starts no read until the group's own access check has answered (the style of navigation-levels.test.ts,
// "a link prefetch makes no Graph request"; its own file because that file's harness mocks the company pages' guards, not the group's).
import { describe, expect, it, vi } from "vitest";

const readMessages = vi.fn(() => []);
const readSignal = vi.fn(() => []);
const readInbox = vi.fn(() => ({ results: [] }));
let release: (g: unknown) => void = () => undefined;
const checked = new Promise((resolve) => (release = resolve)); // one answer for every call (the real check is memoised per request)
vi.mock("@/lib/group-page", () => ({ loadGroup: () => checked }));
vi.mock("@/lib/group-home", () => ({ readMessages, readSignal, readInbox }));
vi.mock("@/components/group-messages-all", () => ({ GroupMessagesAll: () => null }));

describe("group Messages: a link prefetch reads nothing", () => {
  it("with the group's access check still pending no reader is called; it is called once the check has answered", async () => {
    const { default: Page } = await import("@/app/group/messages/page");
    const pending = Page({ searchParams: Promise.resolve({}) });
    await new Promise((r) => setTimeout(r, 30));
    expect(readMessages).not.toHaveBeenCalled();
    release({ name: "Group", members: [] });
    await pending;
    expect(readMessages).toHaveBeenCalledTimes(1); // T-401: and the other two readers of the one page, once each
    expect(readSignal).toHaveBeenCalledTimes(1);
    expect(readInbox).toHaveBeenCalledTimes(1);
  });
});
