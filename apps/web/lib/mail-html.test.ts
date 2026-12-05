// T-361: the mail HTML cleaner. The security heart of the rich-text Mail pane: a designed mail keeps its layout, and every hostile part is ABSENT from the output. Synthetic data only.
import { describe, expect, it } from "vitest";
import { cleanCss, cleanMailHtml, CSP_PICTURES_OFF, CSP_PICTURES_ON, MAX_MAIL_HTML_CHARS, MAX_MAIL_TAGS, picturesOf, safeLink } from "./mail-html";

const clean = (html: string, pictures = false) => cleanMailHtml(html, { pictures });
/** The mail's part of the document (after our own head). */
const body = (html: string, pictures = false) => (clean(html, pictures).doc.split("<body>")[1] ?? "").replace(/<\/body><\/html>$/, "");

const NEWSLETTER = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>TitleOnlyText</title><style>.hdr{background:#112233;color:#fff} @media (max-width:600px){.col{width:100%}}</style></head>
<body bgcolor="#eeeeee" style="margin:0"><table width="600" align="center" cellpadding="0" cellspacing="0" bgcolor="#ffffff"><tr><td class="hdr" style="padding:12px;color:#ffffff">Synthetic Weekly</td></tr>
<tr><td><h1 style="color:#336699">Hello</h1><p>Read <a href="https://news.example.test/a?x=1&amp;y=2" style="color:#0a0">the article</a> or <a href="mailto:desk@news.example.test">write to us</a>.</p>
<img src="https://cdn.example.test/hero.png" alt="Hero picture" width="560"></td></tr></table></body></html>`;

describe("a designed mail keeps its layout", () => {
  it("keeps tables, colours, styles, headings and links; flattens html, head and body; no title text", () => {
    const { doc } = clean(NEWSLETTER);
    for (const kept of ["<table", 'width="600"', 'align="center"', 'bgcolor="#ffffff"', "<tr>", "<td", "padding:12px", "color:#336699", "<h1", "Synthetic Weekly", ".hdr{background:#112233;color:#fff}", "@media (max-width:600px)"]) expect(doc, kept).toContain(kept);
    expect(doc).toContain('href="https://news.example.test/a?x=1&amp;y=2"');
    expect(doc).toContain('href="mailto:desk@news.example.test"');
    expect(body(NEWSLETTER)).not.toMatch(/<(html|head|body|title|meta)\b/);
    expect(body(NEWSLETTER)).not.toContain("TitleOnlyText"); // the <title> text is not shown
    expect(body(NEWSLETTER)).toContain('bgcolor="#eeeeee"'); // the body's colour lives on a wrapping div
    expect(body(NEWSLETTER).startsWith("<div")).toBe(true);
  });
  it("every link opens in a new tab without the opener or the referrer", () => {
    const links = body(NEWSLETTER).match(/<a [^>]*>/g) ?? [];
    expect(links).toHaveLength(2);
    for (const a of links) {
      expect(a).toContain('target="_blank"');
      expect(a).toContain('rel="noopener noreferrer nofollow"');
    }
  });
  it("the document: doctype, the content rule FIRST in the head, base target, white paper, wrapping", () => {
    const { doc } = clean(NEWSLETTER);
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    expect(doc.indexOf("<head>")).toBe(doc.indexOf('<head><meta http-equiv="Content-Security-Policy"') );
    expect(doc).toContain(`content="${CSP_PICTURES_OFF}"`);
    expect(CSP_PICTURES_OFF).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    expect(CSP_PICTURES_ON).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data: https:");
    expect(doc).toContain('<base target="_blank">');
    expect(doc).not.toMatch(/<base [^>]*href/i);
    for (const s of ["background:#fff", "max-width:100%", "overflow-wrap:anywhere", "padding:16px", "margin:0"]) expect(doc).toContain(s);
  });
});

describe("pictures", () => {
  it("off (the default): an https picture is replaced by its alt text in a quiet box, no src anywhere, and the cleaner says the mail HAD one", () => {
    const r = clean(NEWSLETTER);
    expect(r.hadPictures).toBe(true);
    expect(r.doc).toContain('<span class="mail-alt">Hero picture</span>');
    expect(r.doc).not.toContain("cdn.example.test");
    expect(r.doc).not.toMatch(/<img\b/);
    expect(r.doc).toContain(`content="${CSP_PICTURES_OFF}"`);
  });
  it("on: the https picture stays, the content rule widens to https, nothing else changes", () => {
    const r = clean(NEWSLETTER, true);
    expect(r.hadPictures).toBe(true);
    expect(r.doc).toContain('src="https://cdn.example.test/hero.png"');
    expect(r.doc).toContain(`content="${CSP_PICTURES_ON}"`);
  });
  it("a mail without outside pictures reports none, in both modes", () => {
    expect(clean("<p>Hello</p>").hadPictures).toBe(false);
    expect(clean("<p>Hello</p>", true).hadPictures).toBe(false);
  });
  it("http, cid:, relative and protocol-relative pictures never load, even with pictures on; a picture with no alt leaves nothing", () => {
    for (const src of ["http://x.example.test/a.png", "cid:logo@x", "/a.png", "//x.example.test/a.png", "ftp://x/a.png", "file:///etc/passwd", "javascript:alert(1)"]) {
      const out = body(`<img src="${src}" alt="A">`, true);
      expect(out, src).not.toMatch(/<img|src=/);
      expect(out, src).toContain("mail-alt");
    }
    expect(body('<p>a</p><img src="http://x.example.test/p.gif" width="1" height="1"><p>b</p>', true)).not.toMatch(/<img|mail-alt|x\.example/);
  });
  it("a small data: image of png, jpeg, gif or webp stays; svg, other types, bad base64 and a huge one do not", () => {
    const ok = "data:image/png;base64,iVBORw0KGgo=";
    expect(body(`<img src="${ok}" alt="x">`)).toContain(`src="${ok}"`);
    for (const bad of ["data:image/svg+xml;base64,PHN2Zz4=", "data:text/html;base64,PHNjcmlwdD4=", "data:image/png;base64,@@@", `data:image/png;base64,${"A".repeat(100_001)}`, "data:image/png,rawbytes"]) {
      expect(body(`<img src="${bad}" alt="x">`), bad.slice(0, 30)).not.toMatch(/<img|data:/);
    }
  });
  it("srcset, picture and source never survive", () => {
    const out = body('<picture><source srcset="https://x.example.test/a.png"><img src="https://x.example.test/a.png" srcset="https://x.example.test/b.png 2x" alt="p"></picture>', true);
    expect(out).not.toMatch(/srcset|<source|<picture/i);
  });
  it("CSS url(): removed with pictures off (and counted); only https stays with pictures on; data:, relative and javascript: never", () => {
    const html = '<div style="background:url(https://cdn.example.test/bg.png);color:red">x</div><style>.a{background-image:url("https://cdn.example.test/b.png")}.b{color:blue}</style>';
    const off = clean(html);
    expect(off.hadPictures).toBe(true);
    expect(off.doc).not.toMatch(/url\(|cdn\.example/);
    expect(off.doc).toContain("color:red");
    expect(off.doc).toContain(".b{color:blue}");
    const on = clean(html, true);
    expect(on.doc).toContain("url(https://cdn.example.test/bg.png)");
    for (const bad of ["url(data:image/png;base64,AAAA)", "url(/x.png)", "url(javascript:alert(1))", "url(http://x.example.test/a.png)", "url(//x.example.test/a.png)"]) {
      expect(body(`<div style="background:${bad}">x</div>`, true), bad).not.toContain("url(");
    }
  });
  it("the background attribute loads only as https with pictures on", () => {
    expect(body('<table background="https://cdn.example.test/t.png"><tr><td>x</td></tr></table>')).not.toContain("background=");
    expect(body('<table background="https://cdn.example.test/t.png"><tr><td>x</td></tr></table>', true)).toContain('background="https://cdn.example.test/t.png"');
    expect(body('<table background="http://x.example.test/t.png"><tr><td>x</td></tr></table>', true)).not.toContain("background=");
    expect(body('<body background="https://cdn.example.test/t.png"><p>x</p></body>')).not.toContain("background=");
    expect(clean('<table background="https://cdn.example.test/t.png"><tr><td>x</td></tr></table>').hadPictures).toBe(true);
  });
});

describe("hostile mail: the dangerous part is absent from the output", () => {
  const cases: [string, string, RegExp][] = [
    ["script tag", '<p>a</p><script>alert(1)</script><script src="https://evil.example.test/x.js"></script>', /<script|alert\(|evil\.example/i],
    ["script in mixed case with attributes", '<ScRiPt type="text/javascript">alert(1)</sCrIpT>', /script|alert/i],
    ["img onerror", '<img src="x" onerror="alert(1)" alt="a">', /onerror|alert/i],
    ["event attributes on allowed tags", '<p onclick="x()" onmouseover="y()" ONLOAD="z()">t</p><table onfocus="q()"><tr><td onclick="w()">c</td></tr></table>', /\son\w+=|x\(\)|y\(\)|z\(\)|q\(\)|w\(\)/i],
    ["javascript: link", '<a href="javascript:alert(1)">x</a>', /javascript|alert/i],
    ["javascript: with tabs and newlines", '<a href="jav\tasc\nri\rpt:alert(1)">x</a>', /javascript|alert|href/i],
    ["javascript: with entities", '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a><a href="java&Tab;script:alert(2)">y</a><a href="&#x6A;avascript&colon;alert(3)">z</a>', /javascript|alert|href/i],
    ["javascript: in mixed case and with spaces", '<a href="  JaVaScRiPt:alert(1)">x</a><a href="\u0001javascript:alert(2)">y</a>', /javascript|alert|href/i],
    ["data: and vbscript: and file: links", '<a href="data:text/html;base64,PHNjcmlwdD4=">a</a><a href="vbscript:msgbox(1)">b</a><a href="file:///etc/passwd">c</a>', /data:|vbscript|file:|href/i],
    ["protocol-relative and relative links", '<a href="//evil.example.test/x">a</a><a href="/path">b</a><a href="x.html">c</a><a href="#top">d</a>', /href/i],
    ["link with a control character", '<a href="https://ok.example.test/a\u0007b">x</a>', /href/i],
    ["form and controls", '<form action="https://evil.example.test/p" method="post"><input name="p" type="password"><textarea>t</textarea><select><option>o</option></select><button>go</button></form>', /<form|<input|<textarea|<select|<button|evil\.example|action=/i],
    ["iframe with fallback", '<iframe src="https://evil.example.test/"><p>fallback</p></iframe>after', /iframe|evil\.example|fallback/i],
    ["frame, frameset, object, embed, applet", '<frameset><frame src="x"></frameset><object data="x"><param name="a"></object><embed src="x"><applet code="x"></applet>', /frame|<object|<embed|<applet|<param/i],
    ["meta refresh", '<meta http-equiv="refresh" content="0;url=https://evil.example.test/"><p>t</p>', /refresh|evil\.example|url=/i],
    ["base href", '<base href="https://evil.example.test/"><a href="x">l</a>', /<base[^>]*href|evil\.example/i],
    ["link stylesheet", '<link rel="stylesheet" href="https://evil.example.test/s.css"><p>t</p>', /<link|evil\.example|stylesheet/i],
    ["svg onload", '<svg onload="alert(1)"><circle r="5"/></svg><svg><script>alert(2)</script></svg>', /svg|onload|alert|circle/i],
    ["math tricks", '<math><mi xlink:href="javascript:alert(1)">x</mi><annotation-xml encoding="text/html"><script>alert(2)</script></annotation-xml></math>', /math|javascript|alert|<script/i],
    ["audio, video, source", '<video src="https://evil.example.test/v"><source src="x"></video><audio src="y"></audio>', /video|audio|source|evil\.example/i],
    ["template and slot", '<template><script>alert(1)</script></template><slot>s</slot>', /template|slot|alert/i],
    ["position fixed", '<div style="position:fixed;top:0;left:0;width:100%;height:100%">cover</div>', /position/i],
    ["position fixed with spaces, case and comments", '<div style="PoSiTiOn : /**/ fIxEd; top:0">x</div><div style="pos/**/ition:sticky">y</div>', /position|fixed|sticky/i],
    ["position fixed through an escape", '<div style="p\\6fsition:fixed">x</div><div style="position:\\66ixed">y</div>', /(^|[\s;"'])position\s*:\s*(fixed|sticky)/i],
    ["pic: background url with pictures off", '<div style="background:url(https://evil.example.test/t.gif)">x</div>', /url\(|evil\.example/i],
    ["css url through an escape or comment", '<div style="background:u\\72l(https://evil.example.test/t.gif)">x</div><div style="background:ur/**/l(https://evil.example.test/t.gif)">y</div>', /\burl\(/i],
    ["@import", '<style>@import url("https://evil.example.test/a.css"); @import "b.css"; p{color:red}</style><p>t</p>', /@import|evil\.example|b\.css/i],
    ["@import hidden by a comment or escape", '<style>@im/**/port "x.css"; @\\69mport "y.css"; p{color:red}</style>', /@import|x\.css/i],
    ["pic: @font-face", '<style>@font-face{font-family:x;src:url(https://evil.example.test/f.woff)} p{color:red}</style>', /font-face|evil\.example|woff/i],
    ["expression, behavior, -moz-binding", '<p style="width:expression(alert(1))">a</p><p style="behavior:url(x.htc)">b</p><p style="-moz-binding:url(x.xml#y)">c</p><style>p{width:expression(alert(2))}</style>', /expression|behavior|binding|alert|\.htc|x\.xml/i],
    ["javascript: inside css", '<p style="background:url(javascript:alert(1))">a</p><style>p{list-style:url(javascript:alert(2))}</style>', /javascript|alert|url\(/i],
    ["image-set and other css image functions", '<p style="background:image-set(url(https://evil.example.test/a.png) 1x)">a</p><p style="content:-webkit-image-set(url(x) 1x)">b</p>', /image-set|evil\.example/i],
    ["closing iframe breakout attempt", '<p>a</p></iframe><script>alert(1)</script><iframe srcdoc="<script>alert(2)</script>"></iframe>', /iframe|<script|alert|srcdoc/i],
    ["closing textarea breakout attempt", '<textarea></textarea><script>alert(1)</script></textarea><b>after</b>', /textarea|<script|alert/i],
    ["style close breakout", '<style>p{color:red}</style><script>alert(1)</script><style>/*</style><script>alert(2)</script><style>*/</style>', /<script|alert/i],
    ["http picture", '<img src="http://evil.example.test/a.png" alt="x">', /<img|src=|evil\.example/i],
    ["pic: srcset", '<img src="https://ok.example.test/a.png" srcset="https://evil.example.test/b.png 2x, https://evil.example.test/c.png 3x" alt="x">', /srcset|evil\.example|<img/i],
    ["nested and malformed tags", '<scr<script>ipt>alert(1)</scr</script>ipt><img src=x onerror=alert(2)//><a href="javascript:alert(3)"<b>x</b></a><<script>script>alert(4)<</script>/script>', /<script|\sonerror|href=|<img|javascript:/i],
    ["unclosed script", '<p>a</p><script>alert(1)', /script|alert/i],
    ["html comment with conditional content", '<p>a</p><!--[if gte mso 9]><script>alert(1)</script><![endif]--><!--[if !mso]><!--><b>shown</b><!--<![endif]-->', /<!--|alert|<script|\[if/i],
    ["srcdoc, formaction, ping, on* attributes", '<a href="https://ok.example.test" ping="https://evil.example.test/p" onclick="x()">a</a><button formaction="https://evil.example.test">b</button><div srcdoc="x">c</div>', /ping|formaction|srcdoc|evil\.example|onclick/i],
    ["noscript attribute breakout", '<noscript><p title="</noscript><img src=x onerror=alert(1)>">x</p></noscript>', /<img|onerror|alert/i],
    ["markup inside a style block", '<style><img src=x onerror=alert(1)></style><style>p{color:red}</p><script>alert(2)</script></style>', /<img|<script|<\/p>/i],
    ["style inside svg, math and a table", '<svg><style><img src=x onerror=alert(1)></style></svg><math><style><img src=x onerror=alert(2)></style></math><table><style><a href=javascript:alert(3)></style></table>', /<img|onerror|<svg|<math|javascript:/i],
    ["xmp, plaintext, listing, noembed, noframes", '<xmp><script>alert(1)</script></xmp><plaintext><script>alert(2)</script><noembed><script>alert(3)</script></noembed><noframes><script>alert(4)</script></noframes>', /<script|<plaintext|<xmp|<noembed|<noframes/i],
    ["a lone angle bracket and null bytes", '<p>1 < 2 and \u0000<scri\u0000pt>alert(1)</scri\u0000pt></p>', /<script|<scri|alert\(1\)<\/?/i],
  ];
  it.each(cases)("%s", (name, html, forbidden) => {
    for (const pictures of name.startsWith("pic:") ? [false] : [false, true]) {
      const out = body(html, pictures);
      expect(out).not.toMatch(forbidden);
    }
  });
  it("keeps the harmless text around the dangerous parts", () => {
    expect(body('<p>before</p><script>alert(1)</script><p>after</p>')).toContain("<p>before</p><p>after</p>");
    expect(body("<!--[if !mso]><!--><b>shown</b><!--<![endif]-->")).toContain("<b>shown</b>");
  });
  it("the document's own head holds exactly one content rule, the charset, the scheme and our base: nothing from the mail", () => {
    const { doc } = clean('<meta http-equiv="Content-Security-Policy" content="default-src *"><meta http-equiv="refresh" content="0"><base href="https://evil.example.test/"><p>x</p>');
    expect(doc.match(/<meta http-equiv/g)).toHaveLength(1);
    expect(doc).not.toContain("default-src *");
    expect(doc.match(/<base /g)).toHaveLength(1);
  });
  it("an attribute value cannot end the tag or the document: quotes and angle brackets are escaped", () => {
    const out = body('<p title="x&quot;><script>alert(1)</script>">t</p><a href="https://ok.example.test/&quot;><script>alert(2)</script>">l</a>');
    expect(out).not.toMatch(/<script/i);
  });
  it("no mail text in the output survives as markup that can start a new document part", () => {
    const out = body('</body></html><html><head><meta http-equiv="refresh" content="0"></head><body onload="x()"><p>t</p>');
    expect(out).not.toMatch(/<\/?(html|head|body|meta)\b|onload/i);
  });
});

describe("limits", () => {
  it("a very large input is cleaned in bounded time", () => {
    const html = `<table>${"<tr><td style='color:red' onclick='x()'><a href='javascript:1'>x</a><script>1</script></td></tr>".repeat(1500)}</table>`;
    expect(html.length).toBeLessThanOrEqual(MAX_MAIL_HTML_CHARS);
    const t = Date.now();
    const r = clean(html);
    expect(Date.now() - t).toBeLessThan(5000);
    expect(r.doc).not.toMatch(/onclick|javascript|<script/);
  });
  it("deep nesting and a long unclosed comment are bounded too", () => {
    const t = Date.now();
    clean("<div>".repeat(14_000));
    clean(`<p>a</p><!--${"-".repeat(150_000)}`);
    clean(`<style>${"/*".repeat(90_000)}`);
    clean(`<p style="${"a:b;".repeat(45_000)}">x</p>`);
    expect(Date.now() - t).toBeLessThan(10_000);
  });
  it("more than the limit is refused with one quiet sentence and the strict content rule", () => {
    const r = clean(`<p>${"x".repeat(MAX_MAIL_HTML_CHARS + 1)}</p>`, true);
    expect(r.hadPictures).toBe(false);
    expect(r.doc).toContain("too long to show");
    expect(r.doc).toContain(`content="${CSP_PICTURES_OFF}"`);
    expect(r.doc.length).toBeLessThan(5000);
  });
  it("the bounds: 200,000 characters and 15,000 tags", () => {
    expect(MAX_MAIL_HTML_CHARS).toBe(200_000);
    expect(MAX_MAIL_TAGS).toBe(15_000);
  });
  it("the reviewer's three slow inputs, scaled to the bounds, are each answered fast (and without a hang)", () => {
    const inputs = ["<x>".repeat(66_000), "<p><x>".repeat(33_000), "<div>".repeat(39_000)]; // each under 200,000 characters
    for (const html of inputs) {
      expect(html.length).toBeLessThanOrEqual(MAX_MAIL_HTML_CHARS);
      const t = Date.now();
      const r = clean(html);
      expect(Date.now() - t, "seconds").toBeLessThan(3000);
      expect(r.useText).toBe(true); // all three have more than 15,000 tags
    }
  });
  it("just under the tag limit it is parsed, in good time", () => {
    const t = Date.now();
    const r = clean("<p><x></p>".repeat(MAX_MAIL_TAGS / 3 - 1));
    expect(Date.now() - t).toBeLessThan(3000);
    expect(r.useText).toBeUndefined();
    expect(r.doc).toContain("<body>");
  });
  it("more than 15,000 tags: not parsed at all; the answer says to use the text form and carries no document", () => {
    const r = clean("<b>".repeat(MAX_MAIL_TAGS + 1));
    expect(r).toEqual({ doc: "", hadPictures: false, useText: true });
  });
  it("an empty mail is an empty page, not an error", () => {
    expect(clean("").doc).toContain("<body></body>");
  });
});

describe("helpers", () => {
  it("safeLink: https, http and mailto only", () => {
    for (const ok of ["https://a.example.test/x", "http://a.example.test", "mailto:a@b.example.test", " HTTPS://A.EXAMPLE.TEST "]) expect(safeLink(ok), ok).not.toBeNull();
    for (const bad of ["javascript:x", "data:text/html,x", "//a.example.test", "/x", "", "https://a.exam\nple.test/", "https://a\u0000b.example.test", "https://a.example.test/​", undefined]) expect(safeLink(bad), String(bad)).toBeNull();
  });
  it("cleanCss: blanks only the piece that holds a forbidden word", () => {
    const seen = { pictures: false };
    expect(cleanCss("color:red;position:fixed;margin:0", false, seen)).toBe("color:red;;margin:0");
    expect(cleanCss("a{color:red}@import 'x';b{margin:0}", false, seen)).toBe("a{color:red};b{margin:0}");
  });
  it("picturesOf: only the exact value 1, once", () => {
    expect(picturesOf({ pictures: "1" })).toBe(true);
    for (const v of [undefined, "0", "true", "", "11", " 1", ["1"], ["1", "1"], "1;x"]) expect(picturesOf({ pictures: v as string }), String(v)).toBe(false);
    expect(picturesOf({})).toBe(false);
  });
});

describe("review fixes", () => {
  it("viewport units are blanked (height:100vh, min-height:100dvh), other sizes stay", () => {
    const seen = { pictures: false };
    expect(cleanCss("height:100vh", false, seen)).toBe("");
    expect(cleanCss("min-height:100dvh;color:red;width:50vw;max-height:10svh;a:1lvh;b:2vmin;c:3vmax;d:4vw", false, seen)).toBe(";color:red;;;;;;");
    expect(cleanCss("height:100px;width:50%;font-size:1.2em", false, seen)).toBe("height:100px;width:50%;font-size:1.2em");
    expect(body('<div style="height:100vh;color:red">x</div>')).toContain('style="color:red"');
    expect(body('<div style="min-height:100dvh">x</div>')).not.toMatch(/dvh/);
  });
  it("the document has a no-referrer meta right after the content rule, and every kept picture says no-referrer", () => {
    const r = clean(NEWSLETTER, true);
    expect(r.doc).toContain(`content="${CSP_PICTURES_ON}"><meta name="referrer" content="no-referrer"><meta charset`);
    const imgs = body(NEWSLETTER, true).match(/<img [^>]*>/g) ?? [];
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toContain('referrerpolicy="no-referrer"');
    const data = body('<img src="data:image/png;base64,AAAA" referrerpolicy="unsafe-url">', false).match(/<img [^>]*>/g) ?? [];
    expect(data[0]).toContain('referrerpolicy="no-referrer"');
    expect(data[0]).not.toContain("unsafe-url");
  });
  it("direction-override and other spoofing characters are removed from text, alt and title", () => {
    const out = body('<p>pay <a href="https://a.example.test/" title="t\u202Ex">evil\u202Efdp.exe\u200F</a> now\u0001</p><img alt="a\u202Eb" src="https://c.example.test/p.png">', true);
    expect(out).not.toMatch(/[\u202a-\u202e\u200e\u200f\u0001]/);
    expect(out).toContain("evilfdp.exe");
    expect(out).toContain('title="tx"');
    expect(out).toContain('alt="ab"');
    expect(body('<img alt="x\u202Ey" src="https://c.example.test/p.png">', false)).toContain("xy");
  });
});
