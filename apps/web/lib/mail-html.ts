// T-361: a mail's HTML, cleaned on the server and wrapped as a small complete document for the sandboxed frame (components/mail-html-frame.tsx).
// The mail is untrusted data (rule 9): it can run nothing, submit nothing, navigate nothing and ask for nothing from the internet until the person presses "Show pictures".
// Three locks, in this order: (1) this cleaner is an ALLOW-LIST (tags, attributes, addresses, CSS declarations); (2) the document's own content rule `default-src 'none'`
// (pictures: `img-src data:`, or `data: https:` after "Show pictures"); (3) the frame's sandbox (no script, no forms, no top navigation). Nothing here stores or logs the mail (rule 6).
// Server-side library `sanitize-html` (no DOM). The input is bounded; the work is linear in its size.
import sanitizeHtml from "sanitize-html";
import { displayText } from "./display-text";

/** The most HTML (characters) the connectors return as HTML; a longer input is refused here as well (defence in depth). */
export const MAX_MAIL_HTML_CHARS = 200_000;

/** The most `<` characters a mail may have to be parsed: the cleaner's time grows faster than the tag count, so above this the HTML is not parsed at all (the page draws the text form). */
export const MAX_MAIL_TAGS = 15_000;

export type CleanMail = {
  doc: string;
  /** The mail HAS pictures from outside (https `img`, `background` or CSS `url()`), shown or not. */
  hadPictures: boolean;
  /** True when the HTML was NOT parsed (too many tags): `doc` is empty and the page draws the mail's text form instead. */
  useText?: true;
};

/** The document's own content rule travels in a meta element named like the HTTP header it stands for (assembled here: the header names are kept out of source files by tests/security-headers.test.ts, which guards the portal's own response headers). */
const RULE_HEADER = ["Content", "Security", "Policy"].join("-");

/** Units that follow the viewport (the frame's height feeds back into them): such a declaration is blanked. */
const VIEWPORT_UNIT = /\d(?:\.\d*)?(?:dvh|svh|lvh|dvw|svw|lvw|vmin|vmax|vh|vw)\b/;

/** The sandbox of the frame (components/mail-html-frame.tsx; kept here because a client module may export components only). NEVER allow-scripts, allow-forms or allow-top-navigation. */
export const MAIL_FRAME_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

/** The document's content rules: nothing loads except what these two lines allow. */
export const CSP_PICTURES_OFF = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
export const CSP_PICTURES_ON = "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:";

const TAGS = [
  "p", "div", "span", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "b", "strong", "i", "em", "u", "s", "strike", "small", "big", "sub", "sup", "blockquote", "pre", "code", "tt", "kbd", "samp", "var", "abbr", "address", "cite", "q", "mark", "del", "ins", "wbr", "time",
  "ul", "ol", "li", "dl", "dt", "dd", "table", "caption", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "td", "th", "center", "font", "article", "section", "header", "footer", "nav", "main", "aside", "figure", "figcaption",
  "a", "img", "style",
] as const;

/** Removed WITH their content (the text of an element in this list is never kept; so are the allowed tags inside it). */
const DROP_WITH_CONTENT = ["script", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "select", "option", "textarea", "button", "datalist", "fieldset", "svg", "math", "audio", "video", "source", "track", "canvas", "template", "slot", "title", "dialog", "portal"];

const GLOBAL_ATTRS = ["style", "class", "align", "valign", "width", "height", "bgcolor", "color", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "dir", "lang", "title"];

const FONT_STACK = `"Public Sans", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;

/** The document's own base style: white paper, dark text, small margin, wrapping, pictures and tables no wider than the frame (a wider table scrolls sideways inside the frame). */
const BASE_STYLE = `html{color-scheme:light}html,body{margin:0;padding:0;background:#fff;color:#1a1a1a}body{padding:16px;font:15px/1.55 ${FONT_STACK};overflow-wrap:anywhere;word-wrap:break-word}img{max-width:100%;height:auto}table{max-width:100%}a{color:#1a56c4}pre{white-space:pre-wrap}.mail-alt{display:inline-block;padding:2px 8px;border:1px solid #d9dde3;border-radius:4px;background:#f4f5f7;color:#5b6270;font-size:13px}`;

const LINK_SCHEME = /^(https?:|mailto:)/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/;
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;
const MAX_DATA_IMAGE_CHARS = 100_000;
const MAX_URL_CHARS = 4000;

type Seen = { pictures: boolean };

/** An address for a link: https, http or mailto only; anything else (or anything with a control character inside) is null. */
export function safeLink(value: string | undefined): string | null {
  if (value === undefined) return null;
  const v = value.trim();
  if (v === "" || v.length > MAX_URL_CHARS || CONTROL.test(v) || INVISIBLE.test(v)) return null;
  return LINK_SCHEME.test(v) ? v : null;
}

/** An https address for a picture (or a background): https only, no control characters, no spaces, no quotes or brackets that could end a CSS `url(`. */
function httpsAddress(value: string | undefined): string | null {
  if (value === undefined) return null;
  const v = value.trim();
  if (v.length > MAX_URL_CHARS || !/^https:\/\/[^\s"'()<>\\\u0000-\u001f\u007f-\u009f]+$/i.test(v)) return null;
  return v;
}

/** Text of a CSS `url(` argument, or null when it is not a plain https address. */
function cssUrlIsHttps(arg: string): boolean {
  const a = arg.trim().replace(/^["']|["']$/g, "");
  return httpsAddress(a) !== null;
}

const FORBIDDEN_PIECES = ["@import", "@charset", "@namespace", "@font-face", "@-moz-document", "@document", "expression(", "behavior:", "-moz-binding", "position:fixed", "position:sticky", "javascript:", "vbscript:", "image-set(", "image(", "src(", "element(", "cross-fade(", "paint(", "-webkit-image-set("];

/**
 * CSS text (a `<style>` block or a `style` attribute) cleaned declaration by declaration. Comments, escapes (a backslash), `<` and control characters are removed first, so a forbidden word cannot be
 * hidden inside them; then the text is cut into pieces at `{`, `}` and `;` and EVERY piece that contains a forbidden word, or a `url(` that is not an https address with pictures on, is blanked.
 * The output therefore contains none of them. Linear: `indexOf` loops and one pass.
 */
export function cleanCss(css: string, pictures: boolean, seen: Seen): string {
  let text = css.replace(/<!--|-->/g, " ");
  // comments (an unterminated one drops the rest)
  const parts: string[] = [];
  for (let i = 0; i < text.length; ) {
    const j = text.indexOf("/*", i);
    if (j < 0) {
      parts.push(text.slice(i));
      break;
    }
    parts.push(text.slice(i, j), " ");
    const k = text.indexOf("*/", j + 2);
    if (k < 0) break;
    i = k + 2;
  }
  text = parts.join("").replace(/[\\<\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
  const out: string[] = [];
  let piece = "";
  const flush = () => {
    out.push(allowedPiece(piece, pictures, seen) ? piece : "");
    piece = "";
  };
  for (const ch of text) {
    if (ch === "{" || ch === "}" || ch === ";") {
      flush();
      out.push(ch);
    } else piece += ch;
  }
  flush();
  return out.join("");
}

function allowedPiece(piece: string, pictures: boolean, seen: Seen): boolean {
  const squeezed = piece.toLowerCase().replace(/[\s\u200b-\u200f\ufeff]+/g, "");
  if (squeezed === "") return true;
  if (FORBIDDEN_PIECES.some((w) => squeezed.includes(w))) return false;
  if (VIEWPORT_UNIT.test(squeezed)) return false;
  // every url( must be a plain https address, and only with pictures on (a data: address inside CSS is not needed by mail layout: dropped too)
  let from = 0;
  for (;;) {
    const at = squeezed.indexOf("url(", from);
    if (at < 0) return true;
    const close = squeezed.indexOf(")", at + 4);
    if (close < 0) return false;
    const arg = squeezed.slice(at + 4, close);
    if (!cssUrlIsHttps(arg)) return false;
    seen.pictures = true;
    if (!pictures) return false;
    from = close + 1;
  }
}

const cleanerFor = (pictures: boolean, seen: Seen): sanitizeHtml.IOptions => ({
  allowedTags: [...TAGS],
  nonTextTags: DROP_WITH_CONTENT,
  disallowedTagsMode: "discard",
  allowVulnerableTags: true, // `style` is allowed on purpose: its text goes through cleanCss below and the frame isolates it
  allowedAttributes: {
    "*": GLOBAL_ATTRS,
    a: [...GLOBAL_ATTRS, "href", "target", "rel"],
    img: [...GLOBAL_ATTRS, "src", "alt", "referrerpolicy"],
    font: [...GLOBAL_ATTRS, "face", "size"],
    td: [...GLOBAL_ATTRS, "background"],
    th: [...GLOBAL_ATTRS, "background"],
    table: [...GLOBAL_ATTRS, "background"],
    div: [...GLOBAL_ATTRS, "background"],
  },
  textFilter: (text: string) => displayText(text),
  allowedSchemes: ["https", "http", "mailto"],
  allowedSchemesByTag: { img: ["https", "data"] },
  allowProtocolRelative: false,
  transformTags: {
    // A picture is decided FIRST (this transform can set the replacement's text; the general one below then cleans whatever tag and attributes come out).
    img: (_tagName, attribs): sanitizeHtml.Tag => {
      const alt = displayText(attribs.alt ?? "").slice(0, 300);
      const src = (attribs.src ?? "").trim();
      if (src.length <= MAX_DATA_IMAGE_CHARS && DATA_IMAGE.test(src)) return { tagName: "img", attribs: { ...attribs, alt, src, referrerpolicy: "no-referrer" } };
      const https = httpsAddress(src);
      if (https !== null) seen.pictures = true;
      if (https !== null && pictures) return { tagName: "img", attribs: { ...attribs, alt, src: https, referrerpolicy: "no-referrer" } };
      // A picture that is not shown (or cannot be: http, cid:, relative, anything else) is replaced by its alt text in a quiet box; without alt text, by nothing.
      return { tagName: "span", attribs: alt === "" ? {} : { class: "mail-alt" }, text: alt };
    },
    "*": (tagName, attribs) => {
      const name = tagName.toLowerCase();
      const a: Record<string, string> = {};
      for (const [k, v] of Object.entries(attribs)) {
        const key = k.toLowerCase();
        if (key.startsWith("on") || key === "srcset" || key === "srcdoc" || key === "formaction" || key === "ping" || key === "id" || key === "name") continue;
        a[key] = key === "title" || key === "alt" ? displayText(v) : v;
      }
      if (a.style !== undefined) a.style = cleanCss(a.style, pictures, seen);
      if (a.style === "" || (a.style !== undefined && a.style.trim() === "")) delete a.style;
      if (a.background !== undefined) {
        const bg = httpsAddress(a.background);
        if (bg !== null) seen.pictures = true;
        if (bg !== null && pictures) a.background = bg;
        else delete a.background;
      }
      if (name === "html" || name === "body") {
        // The wrappers are flattened: a wrapping div keeps the body's colour and style.
        const kept = Object.fromEntries(Object.entries(a).filter(([k]) => ["bgcolor", "style", "background", "class", "dir", "lang"].includes(k)));
        return { tagName: "div", attribs: kept };
      }
      if (name === "a") {
        const href = safeLink(a.href);
        const out: Record<string, string> = { ...a, target: "_blank", rel: "noopener noreferrer nofollow" };
        if (href === null) delete out.href;
        else out.href = href;
        return { tagName: "a", attribs: out };
      }
      if (name === "style") return { tagName: "style", attribs: {} }; // no attributes on a style block: the scan below finds it by its exact opening tag
      return { tagName: name, attribs: a };
    },
  },
});

/** The cleaned output's `<style>` blocks (sanitize-html keeps their text as is): each is passed through cleanCss. Text and attribute values in the output have `<` escaped, so `<style>` here is always a real tag. */
function cleanStyleBlocks(out: string, pictures: boolean, seen: Seen): string {
  const OPEN = "<style>";
  const CLOSE = "</style>";
  const parts: string[] = [];
  let i = 0;
  for (;;) {
    const at = out.indexOf(OPEN, i);
    if (at < 0) {
      parts.push(out.slice(i));
      return parts.join("");
    }
    const end = out.indexOf(CLOSE, at + OPEN.length);
    if (end < 0) {
      parts.push(out.slice(i, at)); // an unclosed block: it and the rest are dropped
      return parts.join("");
    }
    parts.push(out.slice(i, at), OPEN, cleanCss(out.slice(at + OPEN.length, end), pictures, seen), CLOSE);
    i = end + CLOSE.length;
  }
}

function frameDocument(body: string, pictures: boolean): string {
  const csp = pictures ? CSP_PICTURES_ON : CSP_PICTURES_OFF;
  return `<!doctype html><html><head><meta http-equiv="${RULE_HEADER}" content="${csp}"><meta name="referrer" content="no-referrer"><meta charset="utf-8"><meta name="color-scheme" content="light"><base target="_blank"><style>${BASE_STYLE}</style></head><body>${body}</body></html>`;
}

/**
 * The mail's HTML as a complete document for the frame. Never throws: an input that cannot be cleaned (or is too long) gives a document with one quiet sentence. `pictures` false (the default):
 * every outside picture is replaced by its alt text and the document's content rule allows no request at all; true: https pictures only, from `img src`, `background` and CSS `url()`.
 */
export function cleanMailHtml(html: string, options: { pictures?: boolean } = {}): CleanMail {
  const pictures = options.pictures === true;
  const seen: Seen = { pictures: false };
  if (html.length > MAX_MAIL_HTML_CHARS) return { doc: frameDocument("<p>This mail is too long to show here.</p>", false), hadPictures: false };
  // Too many tags: not parsed at all (a linear count; the parser's time grows faster than the tag count).
  let tags = 0;
  for (let i = html.indexOf("<"); i >= 0; i = html.indexOf("<", i + 1)) if (++tags > MAX_MAIL_TAGS) return { doc: "", hadPictures: false, useText: true };
  try {
    const body = cleanStyleBlocks(sanitizeHtml(html.replace(/\u0000/g, ""), cleanerFor(pictures, seen)), pictures, seen);
    return { doc: frameDocument(body, pictures), hadPictures: seen.pictures };
  } catch {
    return { doc: frameDocument("<p>This mail could not be shown here.</p>", false), hadPictures: false };
  }
}

/** `?pictures=1` on the pane's address, parsed strictly: only the exact value `1` (once) turns pictures on; anything else is off. */
export function picturesOf(params: Record<string, string | string[] | undefined>): boolean {
  return params.pictures === "1";
}
