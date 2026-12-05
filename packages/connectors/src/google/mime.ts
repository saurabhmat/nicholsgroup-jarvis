// Gmail `format=full` payload -> readable text (T-063). Walks the MIME tree with hard limits, prefers text/plain,
// falls back to HTML converted to text, skips attachments entirely, and honours `maxChars`. Pure and synchronous: the
// result goes straight into an UntrustedBody and is never stored or logged (rules 6 and 9).
import type { BodyContentType } from "../comms/ephemeral";
import { cut, htmlToText } from "../comms/html-text";

export type GmailPart = {
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailPart[];
};

/** The most HTML (characters) a mail may have to be shown as HTML (T-361). */
export const MAX_HTML_CHARS = 500_000;
const MAX_DEPTH = 12;
const MAX_PARTS = 200;

function header(part: GmailPart, name: string): string {
  const h = part.headers?.find((x) => x.name?.toLowerCase() === name);
  return h?.value ?? "";
}

/** Total decoded bytes read across all parts of one message, and the most any single part may add (hostile input). */
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;

type Budget = { left: number };
/** A decoded part, and whether content of it was dropped (the byte budget, or the character cap): a forward must never be silently shortened (T-352 review). */
type Decoded = { text: string; clipped: boolean };

function decodePart(part: GmailPart, budget: Budget, capChars: number): Decoded | null {
  const data = part.body?.data;
  if (typeof data !== "string" || data === "") return null;
  if (budget.left <= 0) return { text: "", clipped: true };
  const maxBytes = Math.min(budget.left, capChars * 4);
  // base64 carries 3 bytes in 4 characters: never decode more than the budget allows.
  const slice = data.slice(0, Math.ceil((maxBytes * 4) / 3) + 4);
  const all = Buffer.from(slice, "base64url");
  const bytes = all.subarray(0, maxBytes);
  let clipped = slice.length < data.length || all.length > maxBytes;
  budget.left -= bytes.length;
  const charset = /charset="?([A-Za-z0-9_.:-]{1,40})"?/i.exec(header(part, "content-type"))?.[1] ?? "utf-8";
  let decoded: string;
  try {
    decoded = new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(bytes);
  } catch {
    decoded = bytes.toString("utf8");
  }
  if (decoded.length > capChars) clipped = true;
  return { text: decoded.slice(0, capChars), clipped };
}

export { cut, htmlToText };

/**
 * The message text. Attachments (a filename or attachmentId) and non-text parts are never read. text/plain parts are
 * joined in order; with none, text/html parts are converted. Returns the content type of what was produced.
 */
export function extractText(payload: GmailPart, maxChars: number, format: "text" | "html" = "text"): { text: string; contentType: BodyContentType; truncated: boolean } {
  const plain: string[] = [];
  const html: string[] = [];
  const budget: Budget = { left: MAX_TOTAL_BYTES };
  // An HTML part is cut before conversion: the text we return is at most maxChars, markup rarely outweighs it 4:1.
  // In "html" mode (T-361) an HTML part may be as long as MAX_HTML_CHARS: the part is decoded whole, so a document is never half read.
  const capChars = Math.max(Math.min(maxChars * 4, 1_000_000), format === "html" ? MAX_HTML_CHARS + 1 : 0);
  let seen = 0;
  // Content dropped before it became text: a part skipped by the depth or part limit (an attachment is not content), a spent byte budget, a part clipped at the cap.
  // `truncated` is true for ANY of them (T-352 review): the Mail page says "long" and a forward refuses, instead of silently losing the end of the mail.
  let structural = false;
  let plainClipped = false;
  let htmlClipped = false;
  const walk = (part: GmailPart, depth: number): void => {
    const isAttachment = (part.filename ?? "") !== "" || part.body?.attachmentId !== undefined;
    if (depth > MAX_DEPTH || ++seen > MAX_PARTS) {
      if (!isAttachment) structural = true;
      return;
    }
    const type = (part.mimeType ?? "").toLowerCase();
    if (!isAttachment && part.parts === undefined) {
      if (type === "text/plain" || (type === "" && depth === 0)) {
        const t = decodePart(part, budget, capChars);
        if (t !== null) {
          plain.push(t.text);
          plainClipped ||= t.clipped;
        }
      } else if (type === "text/html") {
        const t = decodePart(part, budget, capChars);
        if (t !== null) {
          html.push(t.text);
          htmlClipped ||= t.clipped;
        }
      }
    }
    for (const child of part.parts ?? []) walk(child, depth + 1);
  };
  walk(payload, 0);
  if (format === "html" && html.length > 0 && html.some((h) => h.trim() !== "")) {
    const doc = html.join("\n");
    // Whole or not at all: too long, or any part of it dropped (budget, depth or part limit), reads as the TEXT form with `truncated`, never a half document.
    if (doc.length <= MAX_HTML_CHARS && !htmlClipped && !structural) return { text: doc.replace(/\u0000/g, ""), contentType: "text/html", truncated: false };
    const asText = extractText(payload, maxChars, "text");
    return { ...asText, truncated: true };
  }
  const useHtml = plain.every((p) => p.trim() === "") && html.length > 0;
  const raw = useHtml ? html.map(htmlToText).join("\n\n") : plain.join("\n\n");
  const normalised = raw.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim();
  const { text, truncated } = cut(normalised, maxChars);
  return { text, contentType: "text/plain", truncated: truncated || structural || (useHtml ? htmlClipped : plainClipped) };
}
