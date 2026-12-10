import { describe, expect, it } from "vitest";
import { inboxHref, isGroupItemOpen, isGroupListPath, isGroupMailPath, isListPath, isMailPath, listPrevIs, listQueryOf, noteListPrev, dropListPrev } from "./inbox-links";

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
  it("the list-previous note is per lane and per mail path", () => {
    noteListPrev("PKG", "/PKG/inbox/a");
    expect(listPrevIs("PKG", "/PKG/inbox/a")).toBe(true);
    expect(listPrevIs("PKG", "/PKG/inbox/b")).toBe(false);
    expect(listPrevIs("NC", "/PKG/inbox/a")).toBe(false);
    dropListPrev("PKG");
    expect(listPrevIs("PKG", "/PKG/inbox/a")).toBe(false);
  });
});

describe("isListPath", () => {
  it("is the company's list only", () => {
    for (const p of ["/PKG/inbox", "/PKG/inbox/", "/PKG/inbox?filter=unread"]) expect(isListPath(p), p).toBe(true);
    for (const p of ["/PKG/inbox/a", "/group/inbox", "/PKG", "/PKG/finance"]) expect(isListPath(p), p).toBe(false);
  });
});

describe("the group forms (T-373)", () => {
  it("isGroupMailPath: exactly /group/inbox/<CODE>/<id> (T-401: and /group/messages/<CODE>/<id>)", () => {
    for (const p of ["/group/inbox/AA/m1", "/group/inbox/AA/m1?filter=unread", "/group/inbox/AA/a%2Fb", "/group/inbox/AA/m1/", "/group/messages/AA/m1"]) expect(isGroupMailPath(p), p).toBe(true);
    for (const p of ["/group/inbox", "/group/inbox?x=1", "/group/inbox/AA", "/group/inbox/AA/m1/x", "/group/messages", "/group/texts/AA/m1", "/AA/inbox/m1", "/group", "/group/finance/AA/m1"]) expect(isGroupMailPath(p), p).toBe(false);
  });
  it("isGroupListPath: the group's list only", () => {
    for (const p of ["/group/inbox", "/group/inbox/", "/group/inbox?filter=unread", "/group/messages", "/group/messages?source=signal"]) expect(isGroupListPath(p), p).toBe(true);
    for (const p of ["/group/inbox/AA/m1", "/AA/inbox", "/group", "/group/texts", "/group/messages/AA/m1"]) expect(isGroupListPath(p), p).toBe(false);
  });
  it("T-401 isGroupItemOpen: a Teams pair or a Signal id in the address of /group/messages, by shape only", () => {
    const q = (s: string) => new URLSearchParams(s);
    expect(isGroupItemOpen("/group/messages", q("conn=c1&chat=k1"))).toBe(true);
    expect(isGroupItemOpen("/group/messages", q("signal=abc&signal_company=AA"))).toBe(true);
    expect(isGroupItemOpen("/group/messages", q("conn=c1"))).toBe(false);
    expect(isGroupItemOpen("/group/messages", q("source=email"))).toBe(false);
    expect(isGroupItemOpen("/group/inbox", q("signal=abc"))).toBe(false);
    expect(isGroupItemOpen("/AA/messages", q("conn=c1&chat=k1"))).toBe(false);
  });
  it("every company case answers as before: the group forms never make a company address a mail or a list, and the company forms still refuse every /group address", () => {
    for (const p of ["/PKG/inbox", "/PKG/inbox/m1", "/PKG", "/PKG/inbox/a/b"]) {
      expect(isGroupMailPath(p), p).toBe(false);
      expect(isGroupListPath(p), p).toBe(false);
    }
    for (const p of ["/group/inbox", "/group/inbox/AA/m1", "/group/inbox/AA"]) {
      expect(isMailPath(p), p).toBe(false);
      expect(isListPath(p), p).toBe(false);
    }
  });
});
