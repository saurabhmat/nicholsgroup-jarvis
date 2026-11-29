// T-306 (docs/specs/group-view.md 6.2, 15 item 9): GROUP_VIEW_NAME and GROUP_VIEW_LANES. They are read by parseGroupViewSetting, never by the boot schema:
// a malformed value switches the option off and never stops the app for the companies.
import { describe, expect, it } from "vitest";
import { GROUP_VIEW_ENV_NAMES, parseGroupViewSetting, parseServerEnv, SERVER_ONLY_ENV_NAMES } from "./schema";

const CORE = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_FAKE",
  APP_ENV: "local",
  ENABLED_LANES: "AA,BB",
  SUPABASE_SECRET_KEY: "sb_secret_FAKE",
} as const;

describe("parseGroupViewSetting", () => {
  it("unset: no name, no list, nothing invalid", () => {
    expect(parseGroupViewSetting({})).toEqual({ name: null, lanes: null, invalid: [] });
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "", GROUP_VIEW_LANES: "   " })).toEqual({ name: null, lanes: null, invalid: [] });
  });

  it("takes a trimmed valid name and a deduplicated list", () => {
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "  Sample Group  ", GROUP_VIEW_LANES: "AA, BB,AA" })).toEqual({ name: "Sample Group", lanes: ["AA", "BB"], invalid: [] });
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "A & B, Co. O'Neil-2" }).name).toBe("A & B, Co. O'Neil-2");
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "x".repeat(40) }).name).toHaveLength(40);
  });

  it("Latin letters only: a Cyrillic look-alike, the Hangul filler and other scripts are refused; a decomposed accented name is valid after NFKC", () => {
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "S\u0430mple Group" }).name).toBeNull(); // Cyrillic a
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Sample\u3164Group" }).name).toBeNull(); // Hangul filler
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "\u3164" }).invalid).toEqual(["GROUP_VIEW_NAME"]);
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Sample \u0393roup" }).name).toBeNull(); // Greek capital gamma
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Caf\u0065\u0301 Group" }).name).toBe("Caf\u00e9 Group"); // decomposed e + acute, stored NFC
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Zo\u00eb & Co." }).name).toBe("Zo\u00eb & Co.");
  });

  it("NFKC: fullwidth letters and digits fold to ASCII and are accepted as that ASCII form", () => {
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "\uFF33ample \uFF27roup \uFF12" }).name).toBe("Sample Group 2");
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Group \uFB03" }).name).toBe("Group ffi"); // a ligature expands to Latin letters
  });

  it("runs of spaces collapse to one; only ASCII letters and the accented letters of Latin-1 Supplement and Latin Extended-A are letters", () => {
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Sample    Group  &   Co" }).name).toBe("Sample Group & Co");
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Zo\u00eb \u0141\u00f3d\u017a \u00c5ngstr\u00f6m" }).name).toBe("Zo\u00eb \u0141\u00f3d\u017a \u00c5ngstr\u00f6m"); // Latin-1 and Extended-A accents are accepted
    for (const v of ["Sample \u1D00roup", "Sample \u01C0roup", "Sample \u0131roup", "Sample \u0251roup", "Sample \u00D7 Group", "Sample \u00F7 Group", "Sample \u0180roup", "Sample\tGroup"]) {
      // small capital, U+01C0 (a click), dotless i, Latin alpha, the multiplication and division signs, Latin Extended-B, a tab: all refused
      expect(parseGroupViewSetting({ GROUP_VIEW_NAME: v }).name, JSON.stringify(v)).toBeNull();
    }
    // Accepted: a no-break space folds to a space under NFKC, and the spaces collapse.
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Sample\u00A0\u00A0Group" }).name).toBe("Sample Group");
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "x".repeat(41) }).name).toBeNull();
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: `${"a ".repeat(30)}b` }).name).toBeNull(); // the length rule is checked after the collapse
  });

  it("the name is trimmed AFTER the NFKC and space-collapse step (a leading U+3000 or NBSP becomes a space only then)", () => {
    for (const v of ["\u3000Sample Group", "Sample Group\u3000", "Sample Group ", "\u00A0Sample Group\u00A0", "\u3000\u3000Sample\u3000Group \u00A0"]) expect(parseGroupViewSetting({ GROUP_VIEW_NAME: v }).name, JSON.stringify(v)).toBe("Sample Group");
    expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "\u3000\u3000" })).toEqual({ name: null, lanes: null, invalid: [] }); // blank counts as unset
  });

  it("a modifier letter, an Arabic-Indic digit and a punctuation-only or digit-only name are refused", () => {
    for (const v of ["Sample \u02C6Group", "Sample\uA788", "Group \u0663", "\u0661\u0662", "& . , ' -", "...", "1 2 3", "  - "]) {
      expect(parseGroupViewSetting({ GROUP_VIEW_NAME: v }), JSON.stringify(v)).toEqual({ name: null, lanes: null, invalid: v.trim() === "" ? [] : ["GROUP_VIEW_NAME"] });
    }
  });

  it("a malformed name is never used: the option is off and the variable NAME is reported", () => {
    const bad = ["x".repeat(41), "Group<script>", "Group‮evil", "Gro\u0000up", "Group\nTwo", "Group;", 'Group"', "Group/", "Group_", "Group​", "Group (x)", "Group:"];
    for (const v of bad) {
      const s = parseGroupViewSetting({ GROUP_VIEW_NAME: v });
      expect(s, JSON.stringify(v)).toEqual({ name: null, lanes: null, invalid: ["GROUP_VIEW_NAME"] });
      expect(JSON.stringify(s)).not.toContain("script");
    }
  });

  it("a malformed list fails closed: option off, never 'everything'", () => {
    for (const v of ["aa", "AA,b", "AA;BB", "1A", "AA BB", ",,,"]) {
      expect(parseGroupViewSetting({ GROUP_VIEW_NAME: "Sample Group", GROUP_VIEW_LANES: v }), v).toEqual({ name: null, lanes: null, invalid: ["GROUP_VIEW_LANES"] });
    }
  });
});

describe("the boot schema does not know the group variables", () => {
  it("a malformed group setting never breaks parseServerEnv", () => {
    expect(() => parseServerEnv({ ...CORE, GROUP_VIEW_NAME: "x".repeat(99), GROUP_VIEW_LANES: "bad value" })).not.toThrow();
  });
  it("both names are server-only names (so .env.example must list them: env.test.ts checks)", () => {
    for (const n of GROUP_VIEW_ENV_NAMES) {
      expect(SERVER_ONLY_ENV_NAMES).toContain(n);
      expect(n.startsWith("NEXT_PUBLIC_")).toBe(false);
    }
  });
});
