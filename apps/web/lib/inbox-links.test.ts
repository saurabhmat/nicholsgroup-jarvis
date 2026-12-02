import { describe, expect, it } from "vitest";
import { inboxHref, isMailPath, listPrevKey, listQueryOf } from "./inbox-links";

describe("inboxHref", () => {
  it("is the Jarvis thread route for the lane, with the id as one encoded segment", () => {
    expect(inboxHref("PKG", "18c2f0a1b2c3d4e5")).toBe("/PKG/inbox/18c2f0a1b2c3d4e5");
    expect(inboxHref("PKG", "a/b?c")).toBe("/PKG/inbox/a%2Fb%3Fc");
  });
  it("is never a Google URL", () => {
    expect(inboxHref("PKG", "x")).not.toMatch(/google/);
  });
});

describe("isMailPath (T-349: a mail is open when the address names one)", () => {
  it("the list is not a mail, with or without a query or a trailing slash", () => {
    for (const p of ["/PKG/inbox", "/PKG/inbox/", "/PKG/inbox?filter=important", "/PKG/inbox/?view=waiting"]) expect(isMailPath(p), p).toBe(false);
  });
  it("a mail address is, with its query and with an id that needs encoding", () => {
    for (const p of ["/PKG/inbox/18c2f0a1", "/PKG/inbox/18c2f0a1?filter=unread", "/PKG/inbox/a%2Fb%3Fc", "/AA/inbox/AAMkAD%3D%3D"]) expect(isMailPath(p), p).toBe(true);
  });
  it("other pages and the group scope are not", () => {
    for (const p of ["/PKG", "/PKG/messages/x", "/PKG/finance/inbox", "/group/inbox", "/group/inbox/x", "/inbox/x"]) expect(isMailPath(p), p).toBe(false);
  });
});

describe("listQueryOf (T-349: what a row link and Close keep)", () => {
  it("keeps the filter and a well-formed mailbox, never the cursor", () => {
    expect(listQueryOf({})).toBe("");
    expect(listQueryOf({ filter: "important" })).toBe("filter=important");
    expect(listQueryOf({ filter: "unread", mailbox: "00000000-0000-4000-8000-0000000000AA", before: "2026-11-01T00:00:00Z", bid: "x" })).toBe("filter=unread&mailbox=00000000-0000-4000-8000-0000000000aa");
  });
  it("keeps the waiting view alone", () => {
    expect(listQueryOf({ view: "waiting", filter: "unread" })).toBe("view=waiting");
  });
  it("drops anything it does not recognise (nothing from the address is echoed)", () => {
    expect(listQueryOf({ filter: "all" })).toBe("");
    expect(listQueryOf({ filter: ["unread", "important"], mailbox: "<script>", view: "x" })).toBe("");
    expect(listQueryOf({ filter: "javascript:alert(1)" })).toBe("");
  });
  it("the sessionStorage key is per lane", () => {
    expect(listPrevKey("PKG")).not.toBe(listPrevKey("NC"));
  });
});
