// T-306 (spec 15 item 9, 13.5): readGroupSetting. A malformed value is never used and is reported once by VARIABLE NAME only, never its value.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

beforeEach(() => {
  warn.mockClear();
  vi.resetModules();
});
afterEach(() => vi.unstubAllEnvs());

async function read() {
  return (await import("@/lib/group-setting")).readGroupSetting();
}

describe("readGroupSetting", () => {
  it("unset: no name, nothing logged", async () => {
    vi.stubEnv("GROUP_VIEW_NAME", "");
    vi.stubEnv("GROUP_VIEW_LANES", "");
    expect(await read()).toEqual({ name: null, lanes: null });
    expect(warn).not.toHaveBeenCalled();
  });

  it("valid: the trimmed name and the list", async () => {
    vi.stubEnv("GROUP_VIEW_NAME", "  Sample Group ");
    vi.stubEnv("GROUP_VIEW_LANES", "AA,BB");
    expect(await read()).toEqual({ name: "Sample Group", lanes: ["AA", "BB"] });
    expect(warn).not.toHaveBeenCalled();
  });

  it("malformed name: option off, one log line with the variable name and not the value, once per process", async () => {
    vi.stubEnv("GROUP_VIEW_NAME", "Bad<value>SECRETISH");
    expect(await read()).toEqual({ name: null, lanes: null });
    expect(await read()).toEqual({ name: null, lanes: null });
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain("GROUP_VIEW_NAME");
    expect(line).not.toContain("SECRETISH");
  });

  it("malformed list: option off (never 'everything')", async () => {
    vi.stubEnv("GROUP_VIEW_NAME", "Sample Group");
    vi.stubEnv("GROUP_VIEW_LANES", "aa;bb");
    expect(await read()).toEqual({ name: null, lanes: null });
    expect(String(warn.mock.calls[0]?.[0])).toContain("GROUP_VIEW_LANES");
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("aa;bb");
  });
});
