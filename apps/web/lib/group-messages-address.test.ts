// T-401: the address of the one Messages page. Every value counts only after it was looked up in what the reads returned.
import { describe, expect, it } from "vitest";
import { companyChoice, itemAsked, messagesAllAddress, openSignalOf, sourceChoice } from "./group-messages-address";
import { mergeMessageItems, type MessageItem } from "./group-merge";

describe("group Messages address", () => {
  it("source and company hold only when offered; anything else is all", () => {
    expect(sourceChoice(["email", "signal"], { source: "signal" })).toBe("signal");
    expect(sourceChoice(["email", "signal"], { source: "teams" })).toBeNull();
    expect(sourceChoice(["email"], { source: ["email", "email"] })).toBeNull();
    expect(companyChoice(["AA", "BB"], { company: "BB" })).toBe("BB");
    expect(companyChoice(["AA", "BB"], { company: "bb" })).toBeNull();
  });
  it("the open Signal conversation is one returned row, exact on both values", () => {
    const rows = [{ laneId: "AA", id: "s1" }, { laneId: "BB", id: "s2" }];
    expect(openSignalOf(rows, { signal: "s2", signal_company: "BB" })).toEqual({ laneId: "BB", id: "s2" });
    expect(openSignalOf(rows, { signal: "s2", signal_company: "AA" })).toBeNull();
    expect(openSignalOf(rows, { signal: "s2" })).toBeNull();
  });
  it("itemAsked looks at the shape only", () => {
    expect(itemAsked({ conn: "c", chat: "k" })).toBe(true);
    expect(itemAsked({ signal: "x" })).toBe(true);
    expect(itemAsked({ conn: "c" })).toBe(false);
    expect(itemAsked({ source: "email" })).toBe(false);
  });
  it("addresses carry accepted values only", () => {
    expect(messagesAllAddress("/group/messages", {})).toBe("/group/messages");
    expect(messagesAllAddress("/group/messages", { source: "teams", company: "AA", conn: "c", chat: "k" })).toBe("/group/messages?source=teams&company=AA&conn=c&chat=k");
    expect(messagesAllAddress("/group/messages", { conn: "c" })).toBe("/group/messages");
    expect(messagesAllAddress("/group/messages", { signal: { laneId: "AA", id: "s1" }, pages: 3 })).toBe("/group/messages?signal=s1&signal_company=AA&pages=3");
  });
  it("the merge is newest first, a row with no time last, ties keep the given order", () => {
    const item = (title: string, at: string | null): MessageItem => ({ source: "email", sourceLabel: "Email", company: { laneId: "AA", laneName: "Alpha Co" }, title, preview: "", at, when: "", unread: false, open: { kind: "email", messageId: title } });
    expect(mergeMessageItems([item("a", null), item("b", "2026-12-01T00:00:00Z"), item("c", "2026-12-02T00:00:00Z"), item("d", "2026-12-01T00:00:00Z"), item("e", "not a time")]).map((i) => i.title)).toEqual(["c", "b", "d", "a", "e"]);
  });
});
