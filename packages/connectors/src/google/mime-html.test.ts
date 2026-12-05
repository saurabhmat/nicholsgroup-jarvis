// T-361: the HTML form of a Gmail body (format "html"): the mail's HTML part where it has one, else the text part; whole or not at all. Synthetic data only.
import { describe, expect, it } from "vitest";
import { extractText, MAX_HTML_CHARS, type GmailPart } from "./mime";

const b64 = (t: string) => Buffer.from(t, "utf8").toString("base64url");
const plain = (t: string): GmailPart => ({ mimeType: "text/plain", body: { data: b64(t) } });
const html = (t: string): GmailPart => ({ mimeType: "text/html", body: { data: b64(t) } });
const alt = (...parts: GmailPart[]): GmailPart => ({ mimeType: "multipart/alternative", parts });

describe("extractText format html", () => {
  it("returns the HTML part as HTML when the mail has one", () => {
    const r = extractText(alt(plain("Hello"), html("<p>Hello <b>there</b></p>")), 200_000, "html");
    expect(r).toEqual({ text: "<p>Hello <b>there</b></p>", contentType: "text/html", truncated: false });
  });
  it("finds the alternative HTML inside multipart/mixed and skips the attachment", () => {
    const att: GmailPart = { mimeType: "text/html", filename: "a.html", body: { attachmentId: "x", data: b64("<p>ATTACHMENT</p>") } };
    const r = extractText({ mimeType: "multipart/mixed", parts: [alt(plain("t"), html("<p>body</p>")), att] }, 200_000, "html");
    expect(r.contentType).toBe("text/html");
    expect(r.text).toBe("<p>body</p>");
  });
  it("without an HTML part the text form comes back as text/plain", () => {
    expect(extractText(plain("Only text"), 200_000, "html")).toEqual({ text: "Only text", contentType: "text/plain", truncated: false });
  });
  it("an HTML part over the limit gives the TEXT form with truncated, never half a document", () => {
    const big = `<p>${"x".repeat(MAX_HTML_CHARS)}</p>`;
    const r = extractText(alt(plain("Short plain"), html(big)), 200_000, "html");
    expect(r.contentType).toBe("text/plain");
    expect(r.truncated).toBe(true);
    expect(r.text).toBe("Short plain");
  });
  it("an HTML part exactly at the limit is whole", () => {
    const doc = "a".repeat(MAX_HTML_CHARS);
    const r = extractText(html(doc), 200_000, "html");
    expect(r.contentType).toBe("text/html");
    expect(r.text.length).toBe(MAX_HTML_CHARS);
  });
  it("the default format is unchanged: HTML-only mail still becomes text", () => {
    const r = extractText(html("<p>Hi</p>"), 200_000);
    expect(r).toEqual({ text: "Hi", contentType: "text/plain", truncated: false });
  });
});
