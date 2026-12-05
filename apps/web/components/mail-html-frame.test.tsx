// @vitest-environment jsdom
// T-361: the sandboxed frame. The sandbox is exact (no script, no forms, no top navigation) and the frame takes the mail's height (floor 120 px) on load and on every resize, with room for its own sideways scroll bar.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAIL_FRAME_SANDBOX } from "@/lib/mail-html";
import { MailHtmlFrame } from "./mail-html-frame";

const doc = { documentElement: { scrollHeight: 500, scrollWidth: 400, clientWidth: 400 }, body: { scrollHeight: 480 } };
let observers: { cb: () => void; disconnected: boolean; observed: unknown[] }[] = [];

beforeEach(() => {
  observers = [];
  Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", { configurable: true, get: () => doc });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      rec: (typeof observers)[number];
      constructor(cb: () => void) {
        this.rec = { cb, disconnected: false, observed: [] };
        observers.push(this.rec);
      }
      observe(t: unknown) {
        this.rec.observed.push(t);
      }
      disconnect() {
        this.rec.disconnected = true;
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  doc.documentElement.scrollHeight = 500;
  doc.documentElement.scrollWidth = 400;
  doc.body.scrollHeight = 480;
});

describe("MailHtmlFrame", () => {
  it("is an iframe with the exact sandbox and the document as srcdoc", () => {
    expect(MAIL_FRAME_SANDBOX).toBe("allow-same-origin allow-popups allow-popups-to-escape-sandbox");
    render(<MailHtmlFrame doc="<!doctype html><p>x</p>" />);
    const f = screen.getByTestId("message-html");
    expect(f.getAttribute("sandbox")).toBe(MAIL_FRAME_SANDBOX);
    expect(f.getAttribute("srcdoc")).toBe("<!doctype html><p>x</p>");
    expect(f.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("takes the document's height, and follows it when it changes", () => {
    render(<MailHtmlFrame doc="<p>x</p>" />);
    const f = screen.getByTestId("message-html");
    expect(f.style.height).toBe("500px");
    doc.documentElement.scrollHeight = 900;
    act(() => observers.at(-1)?.cb());
    expect(f.style.height).toBe("900px");
  });

  it("never smaller than 120 px, and makes room for its sideways scroll bar when a table is wider than the frame", () => {
    doc.documentElement.scrollHeight = 40;
    doc.body.scrollHeight = 30;
    render(<MailHtmlFrame doc="<p>x</p>" />);
    expect(screen.getByTestId("message-html").style.height).toBe("120px");
    doc.documentElement.scrollHeight = 300;
    doc.documentElement.scrollWidth = 700;
    act(() => observers.at(-1)?.cb());
    expect(screen.getByTestId("message-html").style.height).toBe("317px");
  });

  it("measures again on load and on a window resize, and lets go of its observer when it goes away", () => {
    const { unmount } = render(<MailHtmlFrame doc="<p>x</p>" />);
    const f = screen.getByTestId("message-html");
    doc.documentElement.scrollHeight = 650;
    act(() => void f.dispatchEvent(new Event("load")));
    expect(f.style.height).toBe("650px");
    doc.documentElement.scrollHeight = 700;
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(f.style.height).toBe("700px");
    unmount();
    expect(observers.every((o) => o.disconnected)).toBe(true);
  });

  it("caps the height at 6,000 px, stops observing there, and marks the frame as capped", () => {
    doc.documentElement.scrollHeight = 99_999_999;
    render(<MailHtmlFrame doc="<p>x</p>" />);
    const f = screen.getByTestId("message-html");
    expect(f.style.height).toBe("6000px");
    expect(f.getAttribute("data-capped")).toBe("true");
    expect(observers.every((o) => o.disconnected)).toBe(true); // nothing is left watching
  });

  it("ignores a change smaller than 2 px, follows one of 2 px or more", () => {
    render(<MailHtmlFrame doc="<p>x</p>" />);
    const f = screen.getByTestId("message-html");
    expect(f.style.height).toBe("500px");
    doc.documentElement.scrollHeight = 501;
    act(() => observers.at(-1)?.cb());
    expect(f.style.height).toBe("500px");
    doc.documentElement.scrollHeight = 502;
    act(() => observers.at(-1)?.cb());
    expect(f.style.height).toBe("502px");
    expect(f.getAttribute("data-capped")).toBeNull();
  });
});
