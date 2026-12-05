import { describe, expect, it } from "vitest";
import { messagesAddress, messagesChoice } from "./group-messages-address";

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
