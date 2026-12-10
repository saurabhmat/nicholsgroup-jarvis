"use client";
// The Signal composer (T-398; docs/specs/signal.md 10.3, 10.5): plain text, "Send", and the one line "Send posts this exact text to Signal as you (logged)." Pressing Send is the person's approval of that exact text:
// the browser hashes the text it shows and the route proposes, approves and sends it in one request (one send at the bridge). Nothing here draws a name, a number or a sentence taken from an answer (rule 9): the
// sentence of every state is picked by a fixed code (lib/signal-send-text.ts); there is no AI draft button (spec 11), no bulk, no schedule, no second recipient.
// THE REQUEST ID belongs to one composed message, not to one press: it is made at the first press for a text and KEPT for that exact text until the server gives a terminal answer (sent, partial, not sent, refused).
// A retry of the same text (a lost answer, a 429) reuses it, so the database (one action per connection and id) can never send twice; a changed text is another message and gets another id. After a terminal answer
// the next press makes a new one. A double click, a held key and a second press while a send is open are one request (`inFlight`, claimed before the first await).
// WHAT THE PERSON SEES: Sending… -> Sent / Sent to some members only / Not sent (the reason; THE TEXT STAYS in the box) / Outcome unknown (the sentence; the text is NOT put back and not offered for a resend: the
// person checks Signal on their phone first; typing the same text again maps to the same id, so even then it cannot be sent twice). Ctrl/Cmd+Enter sends on a wide screen; Enter is a new line; on a phone only the
// button sends. The text lives in this component's memory only; the one exception is the tab's own session storage for the trip to the authenticator step, written only then and removed when read.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, cn } from "@nichols/ui";
import {
  classifySignalAnswer,
  newSignalRequestId,
  normalizeSignalSendText,
  SIGNAL_COMPOSER_TEXT,
  SIGNAL_SEND_MAX,
  signalSendCount,
  signalSendHash,
  signalSendProblem,
  type SignalSendAnswer,
} from "@/lib/signal-send-text";

type Phase = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "partial" } | { kind: "not_sent"; reason: string } | { kind: "unknown"; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const draftKey = (laneId: string, conversationId: string): string => `signal-step-up-draft:${laneId}:${conversationId}`;

/** After the authenticator step the text of the press that needed it is put back once, from the tab's own storage (written only for that trip, removed as it is read). */
function takeDraft(laneId: string, conversationId: string): string {
  try {
    const key = draftKey(laneId, conversationId);
    const v = window.sessionStorage.getItem(key);
    window.sessionStorage.removeItem(key);
    return v ?? "";
  } catch {
    return "";
  }
}
function putDraft(laneId: string, conversationId: string, text: string): boolean {
  try {
    window.sessionStorage.setItem(draftKey(laneId, conversationId), text);
    return window.sessionStorage.getItem(draftKey(laneId, conversationId)) === text;
  } catch {
    return false;
  }
}

export function SignalComposer({ laneId, conversationId, returnTo }: { laneId: string; conversationId: string; /** T-401: where the authenticator step comes back to; default: the company's own page with this conversation open. */ returnTo?: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [announce, setAnnounce] = useState("");
  const inFlight = useRef(false);
  const latest = useRef("");
  const box = useRef<HTMLTextAreaElement>(null);
  /** canonical text -> the request id of an attempt whose outcome is not terminal. */
  const ids = useRef(new Map<string, string>());

  // the trip to the authenticator step: the text comes back into an empty box, once
  useEffect(() => {
    const kept = takeDraft(laneId, conversationId);
    if (kept !== "") {
      latest.current = kept;
      setText((cur) => (cur === "" ? kept : cur)); // eslint-disable-line react-hooks/set-state-in-effect -- reads the tab's own storage once after mount (never during render)
    }
  }, [laneId, conversationId]);

  const problem = useMemo(() => signalSendProblem(text), [text]);
  const count = useMemo(() => signalSendCount(text), [text]);
  const busy = phase.kind === "sending";
  const canSend = problem === null && !busy;

  const say = useCallback((s: string) => setAnnounce((prev) => (prev.replaceAll("\u200b", "") === s ? (prev.endsWith("\u200b") ? s : `${s}\u200b`) : s)), []);

  const settle = useCallback(
    (a: SignalSendAnswer, canonical: string, sentRaw: string) => {
      switch (a.kind) {
        case "sent":
        case "partial":
          ids.current.delete(canonical);
          if (latest.current === sentRaw) {
            latest.current = "";
            setText("");
          }
          setPhase({ kind: a.kind });
          say(a.kind === "sent" ? SIGNAL_COMPOSER_TEXT.sent : SIGNAL_COMPOSER_TEXT.partial);
          router.refresh(); // the sent message is in the conversation now: one re-read
          return;
        case "not_sent":
        case "refused":
        case "route_refused":
          ids.current.delete(canonical); // nothing was sent and the attempt is closed: the next press is a new message
          setPhase({ kind: "not_sent", reason: a.reason });
          say(`${SIGNAL_COMPOSER_TEXT.notSent}: ${a.reason}`);
          return;
        case "too_soon":
          setPhase({ kind: "not_sent", reason: SIGNAL_COMPOSER_TEXT.tooSoon }); // the id is kept: a retry is the same attempt
          say(SIGNAL_COMPOSER_TEXT.tooSoon);
          return;
        case "signin":
          setPhase({ kind: "not_sent", reason: SIGNAL_COMPOSER_TEXT.signIn });
          say(SIGNAL_COMPOSER_TEXT.signIn);
          return;
        case "stepup": {
          ids.current.delete(canonical); // the proposal was closed on the spot: the next press is a new one
          const back = returnTo ?? `/${laneId}/texts?conv=${conversationId}`;
          if (!putDraft(laneId, conversationId, sentRaw)) {
            setPhase({ kind: "not_sent", reason: SIGNAL_COMPOSER_TEXT.cannotKeepText });
            say(SIGNAL_COMPOSER_TEXT.cannotKeepText);
            return;
          }
          setPhase({ kind: "not_sent", reason: SIGNAL_COMPOSER_TEXT.unlock });
          router.push(`/mfa?reauth=1&next=${encodeURIComponent(back)}`);
          return;
        }
        case "unknown":
          // it may have gone: the text is NOT put back and not offered for a resend (the id of this text stays, so even a retyped copy is the same attempt)
          if (latest.current === sentRaw) {
            latest.current = "";
            setText("");
          }
          setPhase({ kind: "unknown", reason: a.reason });
          say(a.reason);
          return;
      }
    },
    [router, say, laneId, conversationId, returnTo],
  );

  const go = useCallback(async () => {
    if (inFlight.current) return; // a double click or a held key is the same press
    const raw = latest.current;
    if (signalSendProblem(raw) !== null) return;
    inFlight.current = true; // claimed before the first await
    setPhase({ kind: "sending" });
    say(SIGNAL_COMPOSER_TEXT.sending);
    try {
      const canonical = normalizeSignalSendText(raw);
      const hash = await signalSendHash(canonical);
      const id = ids.current.get(canonical) ?? newSignalRequestId();
      if (hash === null || id === null || !UUID.test(id)) {
        setPhase({ kind: "not_sent", reason: SIGNAL_COMPOSER_TEXT.noCrypto });
        return;
      }
      ids.current.set(canonical, id);
      let answer: SignalSendAnswer;
      try {
        const res = await fetch(`/api/lanes/${encodeURIComponent(laneId)}/texts/send`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify({ conversationId, text: canonical, textHash: hash, clientRequestId: id }),
        });
        const body: unknown = await res.json().catch(() => null);
        answer = classifySignalAnswer(res.status, body);
      } catch {
        answer = { kind: "unknown", reason: SIGNAL_COMPOSER_TEXT.network }; // no answer: it may have gone; never a retry from here
      }
      settle(answer, canonical, raw);
    } finally {
      inFlight.current = false;
      box.current?.focus();
    }
  }, [laneId, conversationId, settle, say]);

  function edit(v: string) {
    latest.current = v;
    setText(v);
    if (phase.kind !== "sending" && phase.kind !== "idle") setPhase({ kind: "idle" });
  }
  function onKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return; // not while an input method is composing
    // a wide screen only: on a phone only the button sends (an accidental key must never be an approval)
    if (typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 1024px)").matches) return;
    e.preventDefault();
    void go();
  }

  const over = problem === "too_long";
  return (
    <form
      data-testid="signal-composer"
      className="flex flex-col gap-1.5 border-t border-border bg-card px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 max-lg:sticky max-lg:bottom-0"
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <label htmlFor={`signal-text-${conversationId}`} className="sr-only">
        {SIGNAL_COMPOSER_TEXT.label}
      </label>
      <textarea
        id={`signal-text-${conversationId}`}
        ref={box}
        data-testid="signal-input"
        dir="auto"
        rows={3}
        value={text}
        placeholder={SIGNAL_COMPOSER_TEXT.placeholder}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={onKey}
        aria-invalid={over}
        className="max-h-48 min-h-[4.5rem] w-full resize-y rounded-card border border-input bg-background px-3 py-2 text-body"
      />
      <div className="flex items-center justify-between gap-3">
        <p data-testid="signal-send-line" className="min-w-0 text-small text-muted-foreground">
          {SIGNAL_COMPOSER_TEXT.line}
          <span className="max-lg:hidden"> {SIGNAL_COMPOSER_TEXT.hintDesktop}</span>
        </p>
        <div className="flex shrink-0 items-center gap-3">
          <span data-testid="signal-count" className={cn("text-small", over ? "text-destructive" : "text-muted-foreground")}>
            {over ? `${SIGNAL_COMPOSER_TEXT.countOver} (${count}/${SIGNAL_SEND_MAX})` : text === "" ? null : `${count}/${SIGNAL_SEND_MAX}`}
          </span>
          <Button type="submit" disabled={!canSend} data-testid="signal-send" className="min-h-11 lg:min-h-9">
            {busy ? SIGNAL_COMPOSER_TEXT.sending : SIGNAL_COMPOSER_TEXT.send}
          </Button>
        </div>
      </div>
      <div role="status" aria-live="polite" data-testid="signal-send-state" className="min-h-5 text-small">
        {phase.kind === "sending" ? <span>{SIGNAL_COMPOSER_TEXT.sending}</span> : null}
        {phase.kind === "sent" ? <span>{SIGNAL_COMPOSER_TEXT.sent}</span> : null}
        {phase.kind === "partial" ? <span>{SIGNAL_COMPOSER_TEXT.partial}</span> : null}
        {phase.kind === "not_sent" ? (
          <span data-testid="signal-not-sent">
            <strong>{SIGNAL_COMPOSER_TEXT.notSent}.</strong> {phase.reason}
          </span>
        ) : null}
        {phase.kind === "unknown" ? (
          <span data-testid="signal-unknown">
            <strong>{SIGNAL_COMPOSER_TEXT.unknown}.</strong> {phase.reason} {SIGNAL_COMPOSER_TEXT.unknownHelp}
          </span>
        ) : null}
      </div>
      <span className="sr-only" aria-live="polite" data-testid="signal-announce">
        {announce}
      </span>
    </form>
  );
}
