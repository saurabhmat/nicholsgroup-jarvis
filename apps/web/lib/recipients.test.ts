// T-350 review fix 4 and 5: the shared recipient rule (used by the server's check and the composer's chips).
import { describe, expect, it } from "vitest";
import { addRecipients, derivesFromMail, normalizeLists, sameLists } from "./recipients";

describe("normalizeLists", () => {
  it("lower-cases, removes duplicates (first wins) and takes an address in To out of Cc", () => {
    expect(normalizeLists({ to: ["A@x.test", "a@x.test", "b@x.test"], cc: ["B@x.test", "c@x.test", "C@x.test"] })).toEqual({ to: ["a@x.test", "b@x.test"], cc: ["c@x.test"] });
  });
});
describe("addRecipients", () => {
  const lists = { to: ["a@x.test"], cc: ["c@x.test"] };
  it("refuses a duplicate in the same field and an address of To in Cc; adding to To removes it from Cc", () => {
    expect(addRecipients("to", lists, ["A@x.test"])).toEqual({ lists, refused: ["a@x.test"] });
    expect(addRecipients("cc", lists, ["A@x.test", "C@x.test", "d@x.test"])).toEqual({ lists: { to: ["a@x.test"], cc: ["c@x.test", "d@x.test"] }, refused: ["a@x.test", "c@x.test"] });
    expect(addRecipients("to", lists, ["C@x.test"])).toEqual({ lists: { to: ["a@x.test", "c@x.test"], cc: [] }, refused: [] });
  });
});
describe("derivesFromMail and sameLists", () => {
  it("true while any address is one of the defaults, in either list", () => {
    const d = { to: ["a@x.test"], cc: ["c@x.test"] };
    expect(derivesFromMail({ to: ["z@x.test", "A@x.test"], cc: [] }, d)).toBe(true);
    expect(derivesFromMail({ to: ["z@x.test"], cc: ["C@x.test"] }, d)).toBe(true);
    expect(derivesFromMail({ to: ["z@x.test"], cc: [] }, d)).toBe(false);
    expect(sameLists({ to: ["A@x.test"], cc: [] }, { to: ["a@x.test"], cc: [] })).toBe(true);
    expect(sameLists({ to: ["a@x.test"], cc: [] }, { to: ["a@x.test"], cc: ["c@x.test"] })).toBe(false);
  });
});
