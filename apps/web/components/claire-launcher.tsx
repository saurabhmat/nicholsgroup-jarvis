"use client";
// Claire (T-366; the look is T-371, styles in app/claire.css): the button at the bottom right of a company's Home and the chat window it opens. Mounted once by the
// company layout, so the window and its conversation survive moving between pages of that company and are gone on reload,
// on sign-out and on a company change (the layout remounts). Nothing is written to browser storage. The chat itself is the
// Assistant page's chat in a compact form, loaded on the first open.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ASSISTANT_NAME } from "@nichols/ai/assistant-name";
import { cn } from "@nichols/ui";

const AssistantChat = lazy(() => import("@/components/assistant-chat").then((m) => ({ default: m.AssistantChat })));

const NARROW = "(max-width: 639px)";
/** The headshot (240 x 240, drawn at 62px and 46px): `public/claire-avatar.jpg`, which the proxy's matcher leaves alone. */
const AVATAR = "/claire-avatar.jpg";

/** "Ask ClAIre": the letters "ai" of the name in gold capitals. A screen reader gets the plain name. */
function AskName() {
  const at = ASSISTANT_NAME.toLowerCase().indexOf("ai");
  return (
    <>
      <span className="sr-only">Ask {ASSISTANT_NAME}</span>
      <span aria-hidden="true">
        Ask {at < 0 ? ASSISTANT_NAME : ASSISTANT_NAME.slice(0, at)}
        {at < 0 ? null : <span className="claire-ai">AI</span>}
        {at < 0 ? null : ASSISTANT_NAME.slice(at + 2)}
      </span>
    </>
  );
}

export function ClaireLauncher({ laneId, sources }: { laneId: string; sources: string[] }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false); // the chat is mounted from the first open on, so closing keeps the conversation
  const [chatKey, setChatKey] = useState(0);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const giveFocusBack = useRef(false);

  const home = pathname === `/${laneId}` || pathname === `/${laneId}/`;
  const showButton = open || home;

  const close = useCallback(() => {
    giveFocusBack.current = true;
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open && giveFocusBack.current) {
      giveFocusBack.current = false;
      buttonRef.current?.focus();
    }
  }, [open, showButton]);

  // Opening again puts the cursor in the writing box (the first open does it when the chat has loaded).
  useEffect(() => {
    if (open) windowRef.current?.querySelector<HTMLInputElement>("#claire-input")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  const toggle = () => {
    if (open) return close();
    setLoaded(true);
    setOpen(true);
  };
  // A mail opened from a row: on a phone it fills the screen, so the window steps aside; on a desktop it stays beside it.
  const onOpenMail = () => {
    if (typeof window !== "undefined" && window.matchMedia?.(NARROW).matches) setOpen(false);
  };
  // "mail and calendar", "mail, calendar, Teams": short, so it fits beside the header's buttons.
  const names = sources.map((s) => (s === "Email" ? "mail" : s === "Teams" ? s : s.toLowerCase()));
  const reads = names.length === 2 ? names.join(" and ") : names.join(", ");

  return (
    <>
      {loaded ? (
        <div
          ref={windowRef}
          role="dialog"
          aria-label={ASSISTANT_NAME}
          hidden={!open}
          data-testid="claire-window"
          className={cn(
            "claire-skin claire-window fixed inset-0 z-50 flex flex-col overflow-hidden",
            // From 640px: 384 x 560, above the button (74px tall; it sits above the phone menu until 768px).
            "sm:inset-auto sm:bottom-[calc(10.875rem+env(safe-area-inset-bottom))] sm:right-6 sm:h-[560px] sm:max-h-[calc(100dvh-12.375rem-env(safe-area-inset-bottom))] sm:w-[384px] sm:max-w-[calc(100vw-3rem)]",
            "md:bottom-[110px] md:max-h-[calc(100dvh-144px)]",
            !open && "hidden",
          )}
        >
          <header className="claire-head">
            {/* eslint-disable-next-line @next/next/no-img-element -- a 16 KB file of the app's own: nothing for the image optimiser to do */}
            <img src={AVATAR} alt="" width={46} height={46} className="claire-ava" />
            <div className="flex min-w-0 flex-1 flex-col">
              <h2 className="claire-title">
                <AskName />
              </h2>
              <p className="claire-sub">
                <span aria-hidden="true" className="claire-dot" />
                <span className="truncate" title={`Reads your ${reads}`}>
                  Online · {reads}
                </span>
              </p>
            </div>
            <button type="button" aria-label="New chat" title="Start a new chat" className="claire-head-btn" onClick={() => setChatKey((k) => k + 1)}>
              New
            </button>
            <button type="button" aria-label="Close" onClick={close} className="claire-head-btn claire-head-icon">
              <span aria-hidden="true">–</span>
            </button>
          </header>
          <div className="min-h-0 flex-1">
            <Suspense fallback={<p className="px-4 py-3 text-body text-muted-foreground">Loading…</p>}>
              <AssistantChat key={chatKey} laneId={laneId} sources={sources} compact onOpenMail={onOpenMail} />
            </Suspense>
          </div>
        </div>
      ) : null}
      {showButton ? (
        <button
          ref={buttonRef}
          type="button"
          aria-label={open ? `Close ${ASSISTANT_NAME}` : `Open ${ASSISTANT_NAME}`}
          aria-expanded={open}
          data-testid="claire-button"
          onClick={toggle}
          className="claire-skin claire-launch fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] right-4 z-40 md:bottom-6 md:right-6"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a 16 KB file of the app's own: nothing for the image optimiser to do */}
          <img src={AVATAR} alt="" width={62} height={62} />
          <span className="claire-launch-label">
            <AskName />
          </span>
        </button>
      ) : null}
    </>
  );
}
