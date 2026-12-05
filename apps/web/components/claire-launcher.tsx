"use client";
// Claire (T-366): a round button at the bottom right of a company's Home and the chat window it opens. Mounted once by the
// company layout, so the window and its conversation survive moving between pages of that company and are gone on reload,
// on sign-out and on a company change (the layout remounts). Nothing is written to browser storage. The chat itself is the
// Assistant page's chat in a compact form, loaded on the first open.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ASSISTANT_NAME } from "@nichols/ai/assistant-name";
import { Button, cn } from "@nichols/ui";

const AssistantChat = lazy(() => import("@/components/assistant-chat").then((m) => ({ default: m.AssistantChat })));

const NARROW = "(max-width: 639px)";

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
  const reads = sources.map((s) => (s === "Email" ? "mail" : s.toLowerCase())).join(" and ");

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
            "fixed inset-0 z-50 flex flex-col overflow-hidden bg-card text-foreground",
            "sm:inset-auto sm:bottom-[calc(9.75rem+env(safe-area-inset-bottom))] sm:right-6 sm:h-[600px] sm:max-h-[calc(100dvh-11.25rem-env(safe-area-inset-bottom))] sm:w-[400px] sm:max-w-[calc(100vw-3rem)] sm:rounded-card sm:border sm:border-border sm:shadow-card",
            "md:bottom-[92px] md:max-h-[calc(100dvh-116px)]",
            !open && "hidden",
          )}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:pt-3">
            <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-small font-semibold text-primary-foreground">
              {ASSISTANT_NAME.slice(0, 1)}
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <h2 className="text-body font-semibold leading-tight">{ASSISTANT_NAME}</h2>
              <p className="truncate text-small text-muted-foreground">Your {reads}</p>
            </div>
            <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => setChatKey((k) => k + 1)}>
              New chat
            </Button>
            <button
              type="button"
              aria-label="Close"
              onClick={close}
              className="flex size-11 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-muted focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <span aria-hidden="true">✕</span>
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
          className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] right-4 z-40 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-card transition-colors hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 md:bottom-6 md:right-6"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />
          </svg>
        </button>
      ) : null}
    </>
  );
}
