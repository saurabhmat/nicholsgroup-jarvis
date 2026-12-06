// T-373: the list's query as it rides on the reading pane's address is REBUILT from accepted values, never copied through.
import { describe, expect, it } from "vitest";
import { groupMailHref, paneListQuery } from "./group-merge";

const MEMBERS = ["AA", "BB"];
const CUR = "2026-11-12T10:00:00.000Z|m-1";
const MB = "11111111-1111-4111-8111-111111111111";

describe("paneListQuery (T-373)", () => {
  it("keeps what the list's own address holds", () => {
    expect(paneListQuery({}, MEMBERS)).toBe("");
    expect(paneListQuery({ filter: "unread" }, MEMBERS)).toBe("filter=unread");
    expect(paneListQuery({ view: "waiting", filter: "unread", company: "AA" }, MEMBERS)).toBe("view=waiting");
    expect(paneListQuery({ filter: "important", company: "BB", mailbox: MB.toUpperCase(), "c.AA": CUR, "c.BB": "end" }, MEMBERS)).toBe(`filter=important&company=BB&mailbox=${MB}&c.AA=${encodeURIComponent(CUR)}&c.BB=end`);
  });
  it("drops every value that was not accepted (hostile values, arrays, a company that is no member, a cursor key of another code)", () => {
    expect(paneListQuery({ filter: "<script>", view: "x", company: "ZZ", mailbox: MB, "c.ZZ": CUR }, MEMBERS)).toBe("");
    expect(paneListQuery({ company: "aa", filter: ["unread", "important"] }, MEMBERS)).toBe("");
    expect(paneListQuery({ company: ["AA", "BB"], mailbox: [MB] }, MEMBERS)).toBe("");
    expect(paneListQuery({ company: "AA", mailbox: "not-a-uuid" }, MEMBERS)).toBe("company=AA");
    expect(paneListQuery({ mailbox: MB }, MEMBERS)).toBe(""); // a mailbox without its company is nothing
    expect(paneListQuery({ "c.AA": "javascript:alert(1)", "c.BB": "2026-13-45T99:99:99Z|x", "c.CC": "end" }, MEMBERS)).toBe("");
    expect(paneListQuery({ "c.AA": ["end", "end"] }, MEMBERS)).toBe("");
    expect(paneListQuery({ "c.AA": `2026-11-12T10:00:00.000Z|${"x".repeat(600)}` }, MEMBERS)).toBe("");
  });
  it("never writes more than the keys it knows", () => {
    const q = new URLSearchParams(paneListQuery({ filter: "unread", company: "AA", mailbox: MB, "c.AA": CUR, evil: "1", compose: "reply", pictures: "1" }, MEMBERS));
    expect([...q.keys()].sort()).toEqual(["c.AA", "company", "filter", "mailbox"]);
  });
});

describe("groupMailHref (T-373)", () => {
  it("is /group/inbox/<CODE>/<encoded id> plus the query", () => {
    expect(groupMailHref("/group/inbox", "AA", "a/b c", "")).toBe("/group/inbox/AA/a%2Fb%20c");
    expect(groupMailHref("/group/inbox", "BB", "m1", "filter=unread")).toBe("/group/inbox/BB/m1?filter=unread");
  });
});
