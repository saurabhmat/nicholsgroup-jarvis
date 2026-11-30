// @vitest-environment jsdom
// T-307 (spec 16 test 22): the web Shell wrapper for a company page, as it renders BEFORE the group view changes the shell (taken first, on its own
// commit; must pass unchanged afterwards).
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/PKG/finance", useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/lib/messages-activity-client", () => ({ dotSnapshot: () => false, refreshDot: async () => undefined, subscribeDot: () => () => undefined }));
vi.mock("@/lib/reply-draft-store", () => ({ clearAllDrafts: () => undefined }));

const { Shell } = await import("./shell");

const LANES = [
  { laneId: "APK", name: "Ask Pub K" },
  { laneId: "PKG", name: "Pub K Group" },
];

describe("company Shell snapshot (taken before T-307)", () => {
  it("renders a company page", () => {
    const { container } = render(
      <Shell brand={{ wordmark: "Brand", product: "Portal" }} lanes={LANES} scope={{ kind: "lane", laneId: "PKG" }} firstName="Sam" now={new Date("2026-11-30T15:00:00Z")} signOut={async () => undefined}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(container.innerHTML).toMatchSnapshot();
  });
  it("hides Messages: no Messages dot slot", () => {
    const { container } = render(
      <Shell brand={{ wordmark: "Brand", product: "Portal" }} lanes={LANES} scope={{ kind: "lane", laneId: "APK" }} hiddenKeys={["messages", "finance"]} signOut={async () => undefined}>
        <h1>Content</h1>
      </Shell>,
    );
    expect(container.innerHTML).toMatchSnapshot();
  });
});
