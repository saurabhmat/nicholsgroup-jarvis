// T-307 (spec 16 test 22): the company shell and the company switcher, as they render BEFORE the group view changes the shell. These snapshots
// were taken first, on their own commit, and must pass unchanged afterwards: company pages render byte for byte as before.
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { AppShell } from "./app-shell";
import { LaneSwitcher } from "./lane-switcher";

const BRAND = { wordmark: "Brand", product: "Jarvis · Executive Portal" };
const ONE = [{ laneId: "PKG", name: "Pub K Group" }];
const TWO = [...ONE, { laneId: "APK", name: "Ask Pub K" }];
const noop = () => undefined;
const NOW = new Date("2026-11-30T15:00:00Z");

function shell(over: Partial<Parameters<typeof AppShell>[0]> = {}) {
  return render(
    <AppShell brand={BRAND} lanes={TWO} scope={{ kind: "lane", laneId: "PKG" }} pathname="/PKG" signOut={noop} firstName="Sam" now={NOW} {...over}>
      <h1>Content</h1>
    </AppShell>,
  ).container.innerHTML;
}

describe("company shell snapshots (taken before T-307)", () => {
  it("home, two companies", () => expect(shell()).toMatchSnapshot());
  it("one company (static label)", () => expect(shell({ lanes: ONE })).toMatchSnapshot());
  it("a module page, a module hidden", () => expect(shell({ pathname: "/PKG/calendar", hiddenKeys: ["finance", "projects"] })).toMatchSnapshot());
  it("a page reached from Settings", () => expect(shell({ pathname: "/APK/approvals", scope: { kind: "lane", laneId: "APK" } })).toMatchSnapshot());
  it("the More page", () => expect(shell({ pathname: "/PKG/more" })).toMatchSnapshot());
  it("an accessory on Teams, the Messages group and its tab", () =>
    expect(shell({ navAccessory: (k) => (k === "messages" || k === "conversations" ? <i data-acc={k} /> : null), menuExtra: <button type="button">Theme</button> })).toMatchSnapshot());
});

describe("company switcher snapshots (taken before T-307)", () => {
  const sw = (props: Partial<Parameters<typeof LaneSwitcher>[0]>) => render(<LaneSwitcher lanes={TWO} currentLaneId="PKG" {...props} />).container.innerHTML;
  it("side menu list", () => expect(sw({})).toMatchSnapshot());
  it("iPhone chip, keeping a page", () => expect(sw({ chip: true, segment: "finance" })).toMatchSnapshot());
  it("one company", () => expect(sw({ lanes: ONE })).toMatchSnapshot());
  it("unknown current lane", () => expect(sw({ currentLaneId: "ZZ" })).toMatchSnapshot());
});
