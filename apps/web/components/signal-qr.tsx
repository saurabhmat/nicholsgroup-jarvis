"use client";
// The QR picture of the Signal link address (T-394; docs/specs/signal.md 9.3). Drawn IN THE BROWSER by a small pinned library (qrcode-generator, no dependencies, no network): the address never goes to a
// server, a third party, a log, a URL or storage. The component takes the address as a prop, makes the picture as an inline SVG path and keeps nothing: the address is not put into the page's text,
// an attribute or the accessible name, and the caller drops it when the link ends.
import qrcode from "qrcode-generator";
import { useMemo } from "react";

const QUIET = 4;

/** The picture's modules as one SVG path (dark squares), or null when the text cannot be drawn. Pure: nothing is stored or sent. */
export function qrPath(text: string): { size: number; d: string } | null {
  try {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) d += `M${c + QUIET} ${r + QUIET}h1v1h-1z`;
    return { size: n + QUIET * 2, d };
  } catch {
    return null;
  }
}

export function SignalQr({ uri, label = "QR code to scan with Signal on your phone" }: { uri: string; label?: string }) {
  const art = useMemo(() => qrPath(uri), [uri]);
  if (!art) return <p role="alert">The code could not be drawn. Close this and try again.</p>;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${art.size} ${art.size}`} shapeRendering="crispEdges" className="h-auto w-full max-w-[16rem] rounded bg-white p-2" data-testid="signal-qr">
      <rect width={art.size} height={art.size} fill="#fff" />
      <path d={art.d} fill="#000" />
    </svg>
  );
}
