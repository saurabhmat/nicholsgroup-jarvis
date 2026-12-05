// T-364, T-365: the Mail bar's pure parts.
import { describe, expect, it } from "vitest";
import { listHref, listStateOf, mailboxLabels, mailboxPreviewCss } from "./inbox-bar";

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b2";
const q = (s: string) => new URLSearchParams(s);

describe("mailboxLabels", () => {
  it("the domain when it is unique among the person's mailboxes", () => {
    const l = mailboxLabels([{ connectionId: A, account: "ann@alpha.example.test" }, { connectionId: B, account: "ann@beta.example.test" }]);
    expect(l.get(A)).toBe("alpha.example.test");
    expect(l.get(B)).toBe("beta.example.test");
  });
  it("the full address when the domain repeats", () => {
    const l = mailboxLabels([{ connectionId: A, account: "ann@alpha.example.test" }, { connectionId: B, account: "bob@Alpha.example.test" }, { connectionId: "c", account: "cy@other.example.test" }]);
    expect(l.get(A)).toBe("ann@alpha.example.test");
    expect(l.get(B)).toBe("bob@Alpha.example.test");
    expect(l.get("c")).toBe("other.example.test");
  });
});

describe("the address of a list", () => {
  it("reads the view and the mailbox from the address; anything odd is the plain list", () => {
    expect(listStateOf(q(""))).toEqual({ view: "all", mailbox: null });
    expect(listStateOf(q("filter=unread&mailbox=" + A.toUpperCase()))).toEqual({ view: "unread", mailbox: A });
    expect(listStateOf(q("filter=important"))).toEqual({ view: "important", mailbox: null });
    expect(listStateOf(q("view=waiting&mailbox=" + A))).toEqual({ view: "waiting", mailbox: null });
    expect(listStateOf(q("filter=evil&mailbox=nope"))).toEqual({ view: "all", mailbox: null });
  });
  it("builds the addresses the strips always had", () => {
    expect(listHref("/PKG/inbox", { view: "all", mailbox: null })).toBe("/PKG/inbox");
    expect(listHref("/PKG/inbox", { view: "unread", mailbox: null })).toBe("/PKG/inbox?filter=unread");
    expect(listHref("/PKG/inbox", { view: "all", mailbox: A })).toBe(`/PKG/inbox?mailbox=${A}`);
    expect(listHref("/PKG/inbox", { view: "important", mailbox: A })).toBe(`/PKG/inbox?filter=important&mailbox=${A}`);
    expect(listHref("/PKG/inbox", { view: "waiting", mailbox: A })).toBe("/PKG/inbox?view=waiting");
  });
});

describe("mailboxPreviewCss", () => {
  it("only hides rows of other mailboxes, and only for a well-shaped id", () => {
    const css = mailboxPreviewCss(A) ?? "";
    expect(css).toContain(`:not([data-mailbox="${A}"])`);
    expect(css).toContain("display:none");
    expect(mailboxPreviewCss('x"]{}')).toBeNull();
    expect(mailboxPreviewCss(null)).toBeNull();
  });
});
