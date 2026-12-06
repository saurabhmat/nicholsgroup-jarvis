import { describe, expect, it } from "vitest";
import { messagesAddress, messagesChoice, openChatOf } from "./group-messages-address";

const offers = [
  { laneId: "AA", conns: ["c1", "c2"] },
  { laneId: "BB", conns: ["c3"] },
];

describe("messagesChoice (T-372)", () => {
  it("accepts an offered company and an account of it", () => {
    expect(messagesChoice(offers, { company: "AA", account: "c2" })).toEqual({ company: "AA", account: "c2" });
    expect(messagesChoice(offers, { account: "c3" })).toEqual({ company: null, account: "c3" });
  });
  it("drops everything that was not offered", () => {
    expect(messagesChoice(offers, { company: "ZZ", account: "nope" })).toEqual({ company: null, account: null });
    expect(messagesChoice(offers, { company: "aa" })).toEqual({ company: null, account: null });
    expect(messagesChoice(offers, { company: "<b>", account: "<script>" })).toEqual({ company: null, account: null });
  });
  it("an account of another company than the chosen one is dropped", () => {
    expect(messagesChoice(offers, { company: "AA", account: "c3" })).toEqual({ company: "AA", account: null });
  });
  it("arrays and empty values are dropped", () => {
    expect(messagesChoice(offers, { company: ["AA", "BB"], account: ["c1", "c2"] })).toEqual({ company: null, account: null });
    expect(messagesChoice(offers, { company: "", account: "" })).toEqual({ company: null, account: null });
    expect(messagesChoice(offers, {})).toEqual({ company: null, account: null });
  });
});

describe("messagesAddress (T-372)", () => {
  it("builds from accepted values only", () => {
    expect(messagesAddress("/group/messages", {})).toBe("/group/messages");
    expect(messagesAddress("/group/messages", { company: "AA" })).toBe("/group/messages?company=AA");
    expect(messagesAddress("/group/messages", { company: "AA", account: "c1" })).toBe("/group/messages?company=AA&account=c1");
    expect(messagesAddress("/group/messages", { account: "c3" })).toBe("/group/messages?account=c3");
  });
});

describe("openChatOf (T-375)", () => {
  const rows = [
    { laneId: "AA", conn: "c1", key: "k1" },
    { laneId: "AA", conn: "c2", key: "k2" },
    { laneId: "BB", conn: "c3", key: "k1" },
  ];
  it("opens a row's own (conn, chat) pair, and the company is the row's", () => {
    expect(openChatOf(rows, { conn: "c1", chat: "k1" })).toEqual({ laneId: "AA", conn: "c1", chat: "k1" });
    expect(openChatOf(rows, { conn: "c3", chat: "k1" })).toEqual({ laneId: "BB", conn: "c3", chat: "k1" }); // the same key in two companies: the connection says which row
  });
  it("opens nothing for an unknown connection, another person's, a non-member's, a key of no row, or a pair of two rows", () => {
    for (const q of [{ conn: "zz", chat: "k1" }, { conn: "c1", chat: "k2" }, { conn: "c2", chat: "k1" }, { conn: "c1", chat: "nope" }, { conn: "c1" }, { chat: "k1" }, {}, { conn: "", chat: "" }, { conn: "<b>", chat: "<i>" }, { conn: ["c1"], chat: ["k1"] }, { conn: "C1", chat: "k1" }, { company: "AA", conn: "c1" }]) {
      expect(openChatOf(rows, q), JSON.stringify(q)).toBeNull();
    }
  });
  it("a code in the address is never the company: it is ignored", () => {
    expect(openChatOf(rows, { company: "BB", lane: "BB", conn: "c1", chat: "k1" })).toEqual({ laneId: "AA", conn: "c1", chat: "k1" });
  });
  it("the address of an open chat carries the filters and the pair, and a half pair is dropped", () => {
    expect(messagesAddress("/group/messages", { company: "AA", account: "c1", conn: "c1", chat: "k1" })).toBe("/group/messages?company=AA&account=c1&conn=c1&chat=k1");
    expect(messagesAddress("/group/messages", { conn: "c1" })).toBe("/group/messages");
    expect(messagesAddress("/group/messages", { chat: "k1" })).toBe("/group/messages");
  });
});
