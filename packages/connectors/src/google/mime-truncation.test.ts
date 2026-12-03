// T-352 review: `truncated` is true whenever ANY content was dropped before it became text (the byte budget, the character cap), not only at the final cut. Synthetic data only.
import { describe, expect, it } from "vitest";
import { bodyFromAnswer } from "../microsoft/mail-live";
import { extractText, type GmailPart } from "./mime";

const part = (t: string): GmailPart => ({ mimeType: "text/plain", body: { data: Buffer.from(t, "utf8").toString("base64url") } });

describe("extractText reports every drop", () => {
  it("two 900,000-byte parts fit the 2 MiB budget: not truncated", () => {
    const r = extractText({ mimeType: "multipart/mixed", parts: [part("a".repeat(900_000)), part("b".repeat(900_000))] }, 5_000_000);
    expect(r.truncated).toBe(false);
    expect(r.text.length).toBe(900_000 + 2 + 900_000);
  });
  it("a third part that the byte budget cuts short makes it truncated, and a fourth that finds the budget spent too", () => {
    const parts = [part("a".repeat(900_000)), part("b".repeat(900_000)), part("c".repeat(900_000))];
    expect(extractText({ mimeType: "multipart/mixed", parts }, 5_000_000).truncated).toBe(true);
    expect(extractText({ mimeType: "multipart/mixed", parts: [...parts, part("d".repeat(900_000)), part("e")] }, 5_000_000).truncated).toBe(true);
  });
  it("a single part longer than the character cap is truncated even when the final cut would not say so", () => {
    expect(extractText(part("x".repeat(1_100_000)), 5_000_000).truncated).toBe(true);
  });
  it("an unused HTML part that is clipped does not mark a message whose plain part is whole", () => {
    const html: GmailPart = { mimeType: "text/html", body: { data: Buffer.from("<p>x</p>".repeat(100_000), "utf8").toString("base64url") } };
    expect(extractText({ mimeType: "multipart/alternative", parts: [part("Whole plain text"), html] }, 1000).truncated).toBe(false);
  });
});

describe("bodyFromAnswer reports content clipped before conversion", () => {
  const ans = (contentType: string, content: string) => ({ body: { contentType, content } });
  it("html over four times maxChars is truncated even when its text is short; under it, whole", () => {
    expect(bodyFromAnswer(ans("html", "<i>a</i>".repeat(60_000)), 100_000)?.truncated).toBe(true); // 480,000 characters of markup
    expect(bodyFromAnswer(ans("html", "<i>a</i>".repeat(40_000)), 100_000)?.truncated).toBe(false); // 320,000
  });
  it("plain text over four times maxChars is truncated; a short one is not", () => {
    expect(bodyFromAnswer(ans("text", "x".repeat(400_001)), 100_000)?.truncated).toBe(true);
    expect(bodyFromAnswer(ans("text", "x".repeat(99_999)), 100_000)?.truncated).toBe(false);
  });
});
