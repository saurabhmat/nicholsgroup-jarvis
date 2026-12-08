// T-384: the code a person types or pastes at sign-in is read by its digits.
import { describe, expect, it } from "vitest";
import { cleanCode } from "./sign-in-code";

describe("cleanCode", () => {
  it("keeps six digits as they are", () => {
    expect(cleanCode("123456")).toBe("123456");
  });
  it("drops spaces, hyphens and line breaks of a pasted code", () => {
    expect(cleanCode(" 123456")).toBe("123456");
    expect(cleanCode("123 456\n")).toBe("123456");
    expect(cleanCode("123-456")).toBe("123456");
    expect(cleanCode("\t1 2 3 4 5 6 ")).toBe("123456");
  });
  it("keeps at most six digits and returns what is there for a short code", () => {
    expect(cleanCode("1234567")).toBe("123456");
    expect(cleanCode("12a")).toBe("12");
  });
  it("is empty for anything that is not text", () => {
    expect(cleanCode(null)).toBe("");
    expect(cleanCode(undefined)).toBe("");
    expect(cleanCode(123456)).toBe("");
  });
});
