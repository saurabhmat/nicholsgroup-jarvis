// T-361: a mail's cleaned HTML document (lib/mail-html.ts) in a sandboxed frame. The sandbox has NO `allow-scripts`, `allow-forms` or `allow-top-navigation`: nothing inside the mail can run, submit or navigate the portal.
// `allow-same-origin` lets THIS component read the frame's height (it is the only thing that needs it): with no script allowed in the frame, nothing inside can use the shared origin. Links open in a new tab
// (`allow-popups`, and `allow-popups-to-escape-sandbox` so the page they open is an ordinary page, not a sandboxed one; the cleaner gives every link `noopener noreferrer`).
// The frame grows to the mail's height, so the pane has one scroll bar; a table wider than the frame scrolls sideways INSIDE the frame.
"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export const MAIL_FRAME_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";
const MIN_HEIGHT = 120;
/** Room for the frame's own horizontal scroll bar when a table is wider than the frame (so it does not add a vertical one). */
const H_SCROLLBAR = 17;

export function MailHtmlFrame({ doc }: { doc: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const watching = useRef<ResizeObserver | null>(null);
  const [height, setHeight] = useState(MIN_HEIGHT);

  const measure = useCallback(() => {
    const d = frame.current?.contentDocument;
    if (!d?.documentElement) return;
    const wide = d.documentElement.scrollWidth > d.documentElement.clientWidth + 1;
    const h = Math.max(d.documentElement.scrollHeight, d.body?.scrollHeight ?? 0) + (wide ? H_SCROLLBAR : 0);
    setHeight(Math.max(MIN_HEIGHT, Math.ceil(h)));
  }, []);

  // On load and on every resize of the document (the window, the pane, a late font): measured again. A load that happened before this component hydrated is caught by the first call.
  const attach = useCallback(() => {
    watching.current?.disconnect();
    watching.current = null;
    measure();
    const d = frame.current?.contentDocument;
    if (d?.body && typeof ResizeObserver !== "undefined") {
      watching.current = new ResizeObserver(() => measure());
      watching.current.observe(d.body);
      watching.current.observe(d.documentElement);
    }
  }, [measure]);

  useEffect(() => {
    attach();
    const onWindow = () => measure();
    window.addEventListener("resize", onWindow);
    return () => {
      window.removeEventListener("resize", onWindow);
      watching.current?.disconnect();
      watching.current = null;
    };
  }, [attach, measure, doc]);

  return (
    <iframe
      ref={frame}
      title="Mail text"
      data-testid="message-html"
      srcDoc={doc}
      sandbox={MAIL_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      onLoad={attach}
      style={{ height }}
      className="block w-full rounded-control border border-border bg-white"
    />
  );
}
