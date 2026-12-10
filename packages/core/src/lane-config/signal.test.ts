import { describe, expect, it } from "vitest";
import { ACTION_TYPES, laneConfigSchema, parseLaneConfig, signalSchema } from "./index";

// Synthetic values only (CLAUDE.md rule 10).
const ok = (over: Record<string, unknown> = {}) => ({ bridge: { id: "bridge-1", url: "https://bridge.example.test" }, ...over });
const bad = (m: unknown) => expect(signalSchema.safeParse(m).success).toBe(false);
const good = (m: unknown) => expect(signalSchema.safeParse(m).success).toBe(true);

describe("signal section (T-393)", () => {
  it("is optional: a stored row without it parses unchanged", () => {
    expect(parseLaneConfig({}).signal).toBeUndefined();
    expect("signal" in parseLaneConfig({ enabled_modules: ["finance"] })).toBe(false);
  });
  it("is parsed inside the whole config", () => {
    expect(laneConfigSchema.parse({ signal: ok() }).signal?.bridge.id).toBe("bridge-1");
  });
  it("applies every default", () => {
    expect(signalSchema.parse(ok())).toEqual({
      enabled: false,
      features: ["read"],
      max_accounts_per_person: 1,
      link_roles: ["owner"],
      bridge: { id: "bridge-1", url: "https://bridge.example.test" },
      show_in_group: true,
      show_in_company: true,
    });
  });
  it("needs a bridge", () => {
    bad({});
    bad({ enabled: true });
  });
  it("rejects unknown keys at every level", () => {
    bad(ok({ extra: 1 }));
    bad({ bridge: { id: "b", url: "https://bridge.example.test", extra: 1 } });
    bad(ok({ store_text: true }));
  });
  it("enabled, show_in_group and show_in_company (T-402) are booleans", () => {
    good(ok({ enabled: true, show_in_group: false }));
    good(ok({ show_in_company: false }));
    for (const v of ["true", 1, null]) {
      bad(ok({ enabled: v }));
      bad(ok({ show_in_group: v }));
      bad(ok({ show_in_company: v }));
    }
  });
  it("features: read, send; send needs read; unique; not empty", () => {
    good(ok({ features: ["read"] }));
    good(ok({ features: ["read", "send"] }));
    good(ok({ features: ["send", "read"] }));
    bad(ok({ features: ["send"] }));
    bad(ok({ features: [] }));
    bad(ok({ features: ["read", "read"] }));
    bad(ok({ features: ["write"] }));
    bad(ok({ features: ["read", "send", "x"] }));
  });
  it("max_accounts_per_person: integer 1..2", () => {
    for (const v of [1, 2]) good(ok({ max_accounts_per_person: v }));
    for (const v of [0, 3, 1.5, "1", -1]) bad(ok({ max_accounts_per_person: v }));
  });
  it("link_roles: owner, admin_technical, viewer; unique; not empty", () => {
    good(ok({ link_roles: ["owner", "admin_technical", "viewer"] }));
    good(ok({ link_roles: ["viewer"] }));
    bad(ok({ link_roles: [] }));
    bad(ok({ link_roles: ["owner", "owner"] }));
    bad(ok({ link_roles: ["finance_operator"] }));
    bad(ok({ link_roles: ["owner", "admin_technical", "viewer", "owner"] }));
  });
  it("bridge.id is a slug", () => {
    for (const id of ["bridge-1", "a", "0x", "a".repeat(63)]) good(ok({ bridge: { id, url: "https://b.example.test" } }));
    for (const id of ["", "Bridge", "a_b", "a b", "-a", "a".repeat(64), "a/b"]) bad(ok({ bridge: { id, url: "https://b.example.test" } }));
  });
  it("bridge.url is an https origin and nothing else", () => {
    for (const url of ["https://bridge.example.test", "https://bridge.example.test:8443", "https://a-b.up.example.test"]) good(ok({ bridge: { id: "b", url } }));
    for (const url of [
      "",
      "http://bridge.example.test",
      "https://bridge.example.test/",
      "https://bridge.example.test/path",
      "https://bridge.example.test?x=1",
      "https://bridge.example.test#x",
      "https://user:pw@bridge.example.test",
      "https://user@bridge.example.test",
      "bridge.example.test",
      "ftp://bridge.example.test",
      "https://localhost",
      "https://BRIDGE.example.test",
      "https://" + "a".repeat(200) + ".example.test",
    ])
      bad(ok({ bridge: { id: "b", url } }));
  });
});

describe("approvals.signal_step_up_max_age_s and the action type (T-393)", () => {
  it("default 300, range 300..43200, integers", () => {
    expect(laneConfigSchema.parse({}).approvals.signal_step_up_max_age_s).toBe(300);
    for (const v of [300, 43200]) expect(laneConfigSchema.safeParse({ approvals: { signal_step_up_max_age_s: v } }).success).toBe(true);
    for (const v of [299, 43201, 1.5, "300"]) expect(laneConfigSchema.safeParse({ approvals: { signal_step_up_max_age_s: v } }).success).toBe(false);
  });
  it("signal.message.send is a known action type, with an expiry key", () => {
    expect(ACTION_TYPES).toContain("signal.message.send");
    expect(laneConfigSchema.safeParse({ approvals: { expire_after_hours: { "signal.message.send": 24 } } }).success).toBe(true);
  });
  it("the other step-up windows are unchanged", () => {
    const a = laneConfigSchema.parse({}).approvals;
    expect([a.step_up_max_age_s, a.teams_step_up_max_age_s, a.monday_step_up_max_age_s]).toEqual([300, 300, 300]);
  });
});
