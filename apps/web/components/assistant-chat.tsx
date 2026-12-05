"use client";
// Assistant chat UI (T-106 demo scope). Streams /api/lanes/:laneId/assistant (server-sent events). Answers are shown
// as React text with **bold** only (never HTML); source chips link only to in-app paths and are not prefetched. The
// conversation lives in this component's state and is gone on reload. Pure logic: lib/assistant-client.ts (tested).
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ASSISTANT_NAME } from "@nichols/ai/assistant-name";
import { Alert, AlertDescription, Badge, Button, cn, FreshnessBadge } from "@nichols/ui";
import { asOfLabel, buildMessages, createSseParser, groupCitations, isAllowedExternalUrl, isInAppPath, type Citation } from "@/lib/assistant-client";
import { isInterviewRequest } from "@/lib/brain-interview-client";
import { BrainInterview } from "@/components/brain-interview";

type Turn = {
  role: "user" | "assistant";
  text: string;
  tools?: string[];
  /** Lookups that have answered (the status line says "Writing…" once all started lookups have). */
  toolsDone?: number;
  citations?: Citation[];
  grounding?: { status: string; unverified: string[] };
  error?: string;
  pending?: boolean;
  /** An in-app link shown under the text (the import request, T-220). */
  link?: { href: string; label: string };
};

const TOOL_LABEL: Record<string, string> = {
  list_recent_mail: "Checking mail",
  list_meetings: "Checking the calendar",
  search_mail: "Searching mail",
  read_mail: "Reading a mail",
  list_attention_mail: "Checking what needs you",
  list_teams_chats: "Checking Teams",
  read_teams_chat: "Reading a Teams chat",
};
const ERRORS: Record<string, string> = {
  not_configured: "The assistant is not set up yet.",
  rate_limited: "Too many questions in a minute. Try again shortly.",
  forbidden: "The assistant is not available for your role here.",
  session: "Your session has expired. Reload the page and sign in again.",
  too_long: "This conversation is too long. Start a new chat.",
  aborted: "Stopped.",
  cut_off: "The answer was cut off. Try again.",
  unavailable: "Something went wrong. Try again.",
  invalid_request: "That message could not be sent.",
};
const COMPACT_SUGGESTIONS = ["My important emails", "What needs my attention today?", "What's on my calendar today?"];
const MAX_MAIL_ROWS = 25;
const SUGGESTIONS = ["What needs my attention today?", "What's on my calendar today?", "Any important email I haven't read?"];
const KIND_LABEL: Record<string, string> = { email: "Email", calendar: "Calendar", teams: "Teams" };

/** Plain text with **bold** only: React elements, never HTML, so nothing in the answer can inject markup. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") && p.length > 4 ? (
          <strong key={i} className="font-semibold">
            {p.slice(2, -2)}
          </strong>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

/** "sender · time" (the mail tool's detail line): the time is what follows the last separator. Untrusted text, drawn as text. */
function splitDetail(detail: string | undefined): { sender: string; time: string } {
  if (!detail) return { sender: "", time: "" };
  const i = detail.lastIndexOf(" · ");
  return i < 0 ? { sender: detail, time: "" } : { sender: detail.slice(0, i), time: detail.slice(i + 3) };
}

/** The mails of an answer: one row each, the whole row a link that opens the mail in the Inbox pane (never prefetched). */
function MailRows({ rows, onOpen }: { rows: Citation[]; onOpen?: (() => void) | undefined }) {
  return (
    <section aria-label="Emails" data-testid="assistant-mail-list" className="flex flex-col gap-1">
      <h3 className="text-small font-medium text-muted-foreground">Emails</h3>
      <ul className="flex flex-col divide-y divide-border rounded-control border border-border bg-background">
        {rows.slice(0, MAX_MAIL_ROWS).map((c, j) => {
          const { sender, time } = splitDetail(c.detail);
          const body = (
            <>
              <span className="flex min-w-0 flex-1 flex-col">
                {sender ? <span className="truncate text-small text-foreground">{sender}</span> : null}
                <span className={cn("truncate text-body text-foreground", c.unread === true && "font-semibold")}>{c.label}</span>
              </span>
              {time ? <span className="shrink-0 text-small text-muted-foreground">{time}</span> : null}
            </>
          );
          return (
            <li key={j}>
              {isInAppPath(c.url) ? (
                <Link href={c.url} prefetch={false} onClick={onOpen} className="flex min-h-11 items-center gap-3 px-3 py-2 transition-colors hover:bg-muted">
                  {body}
                </Link>
              ) : isAllowedExternalUrl(c.url) ? (
                // The provider's own link (a mail that is not in the portal's list): a new tab, no referrer.
                <a href={c.url ?? undefined} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center gap-3 px-3 py-2 transition-colors hover:bg-muted">
                  {body}
                </a>
              ) : (
                <div className="flex min-h-11 items-center gap-3 px-3 py-2">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const IMPORT_INTRO = "You can bring in what Claude or ChatGPT already knows about you. You choose what to keep, and nothing is saved until you tick it and click Save.";

const INTERVIEW_INTRO = "Let's set up your brain. I'll ask a few questions at a time and show you the exact change before anything is saved.";

export function AssistantChat({
  laneId,
  sources,
  brainSetup = false,
  compact = false,
  onOpenMail,
}: {
  laneId: string;
  sources: string[];
  brainSetup?: boolean;
  /** The window form (Claire): messages scroll inside, the writing box sits at the bottom, no brain-setup buttons. */
  compact?: boolean;
  /** Called when a mail row is followed (the window closes itself on a phone). */
  onOpenMail?: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  // The setup interview runs in this thread (T-216). It is not a model call: the questions come from the question bank.
  const [interview, setInterview] = useState<"setup" | "assistant" | null>(null);
  const [interviewKey, setInterviewKey] = useState(0);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  // Stop a running answer when the chat goes away (a new chat in the window, a company change).
  useEffect(() => () => abort.current?.abort(), []);
  // The window puts the cursor in the writing box when it opens.
  useEffect(() => {
    if (compact) inputRef.current?.focus();
  }, [compact]);

  // Keep the newest answer in view while it streams.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [turns]);

  const update = (fn: (t: Turn) => Turn) =>
    setTurns((all) => {
      const copy = [...all];
      const last = copy[copy.length - 1];
      if (last && last.role === "assistant") copy[copy.length - 1] = fn(last);
      return copy;
    });

  async function send(text: string) {
    const question = text.trim();
    if (!question || busy) return;
    const kind = brainSetup ? isInterviewRequest(question) : null;
    if (kind === "import") {
      // Answered with a link, not a model call (T-220).
      setTurns((all) => [...all, { role: "user", text: question }, { role: "assistant", text: IMPORT_INTRO, link: { href: `/${encodeURIComponent(laneId)}/onboarding/import`, label: "Import memories" } }]);
      setInput("");
      return;
    }
    if (kind) {
      setTurns((all) => [...all, { role: "user", text: question }, { role: "assistant", text: INTERVIEW_INTRO }]);
      setInput("");
      setInterview(kind);
      setInterviewKey((k) => k + 1); // remount, so a second request restarts from the saved state
      return;
    }
    const messages = buildMessages(turns, question);
    setTurns((all) => [...all, { role: "user", text: question }, { role: "assistant", text: "", tools: [], pending: true }]);
    setInput("");
    setBusy(true);
    const ctl = new AbortController();
    abort.current = ctl;
    let finished = false;
    try {
      const res = await fetch(`/api/lanes/${encodeURIComponent(laneId)}/assistant`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages }),
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) {
        const code = res.status === 401 ? "session" : ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "unavailable";
        update((t) => ({ ...t, error: ERRORS[code] ?? ERRORS.unavailable }));
        finished = true;
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser();
      const apply = (e: { type: string; [k: string]: unknown }) => {
        if (e.type === "text.delta") update((t) => ({ ...t, text: t.text + String(e.text) }));
        else if (e.type === "tool.start") update((t) => ({ ...t, tools: [...(t.tools ?? []), String(e.tool)] }));
        else if (e.type === "tool.result") update((t) => ({ ...t, toolsDone: (t.toolsDone ?? 0) + 1 }));
        else if (e.type === "citations") update((t) => ({ ...t, citations: e.citations as Citation[] }));
        else if (e.type === "grounding") update((t) => ({ ...t, grounding: e.grounding as Turn["grounding"] }));
        else if (e.type === "error") {
          finished = true;
          update((t) => ({ ...t, error: ERRORS[String(e.code)] ?? ERRORS.unavailable }));
        } else if (e.type === "message.done") {
          finished = true;
          update((t) => ({ ...t, pending: false }));
        }
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true })).forEach(apply);
      }
      parser.push(decoder.decode()).forEach(apply);
      parser.end().forEach(apply);
      if (!finished) update((t) => ({ ...t, error: ERRORS.cut_off }));
    } catch {
      if (!finished) update((t) => ({ ...t, error: ctl.signal.aborted ? ERRORS.aborted : ERRORS.unavailable }));
    } finally {
      update((t) => ({ ...t, pending: false }));
      setBusy(false);
      abort.current = null;
      inputRef.current?.focus();
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };
  const now = new Date();

  return (
    <div className={cn("flex flex-col gap-4", compact && "h-full min-h-0 gap-0")} data-testid="assistant-chat">
      <div className={cn(compact ? "claire-msgs flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto" : "contents")}>
      <div className="flex items-start justify-between gap-3">
        {!compact || (turns.length === 0 && !interview) ? (
          // In the window the opening line is Claire's first bubble.
          <p className={compact ? "claire-bubble claire-bot max-w-[86%]" : "text-body text-muted-foreground"}>
            {ASSISTANT_NAME} reads {sources.join(" and ").toLowerCase()} for this company. It can explain and summarise; it cannot send, reply or change anything.
          </p>
        ) : null}
        {!compact && (turns.length > 0 || interview) && !busy ? (
          <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => (setTurns([]), setInterview(null))}>
            New chat
          </Button>
        ) : null}
      </div>
      {turns.length === 0 && !interview ? (
        <div className="flex flex-wrap gap-2">
          {brainSetup && !compact
            ? (["setup", "assistant"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => void send(k === "setup" ? "Set up my brain" : "Set up my Personal Assistant")}
                  className="rounded-full border border-primary bg-primary-tint px-4 py-2 text-body text-foreground transition-colors hover:bg-muted"
                >
                  {k === "setup" ? "Set up my brain" : "Set up my Personal Assistant"}
                </button>
              ))
            : null}
          {(compact ? COMPACT_SUGGESTIONS : SUGGESTIONS).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => void send(s)}
              className={compact ? "claire-chip" : "rounded-full border border-border bg-card px-4 py-2 text-body text-foreground transition-colors hover:bg-muted"}
            >
              {s}
            </button>
          ))}
        </div>
      ) : (
        <ol className={cn("flex flex-col", compact ? "gap-2.5" : "gap-4")}>
          {turns.map((t, i) => (
            <li key={i} className={cn("flex", t.role === "user" ? "justify-end" : "justify-start")}>
              {t.role === "user" ? (
                <div className={compact ? "claire-bubble claire-user max-w-[86%] whitespace-pre-wrap" : "max-w-[85%] whitespace-pre-wrap break-words rounded-card bg-primary px-4 py-2 text-body text-primary-foreground"}>{t.text}</div>
              ) : (
                <div className={compact ? "claire-bubble claire-bot flex w-fit max-w-[95%] flex-col gap-2" : "flex w-full max-w-[95%] flex-col gap-2 rounded-card border border-border bg-card px-4 py-3 text-body"}>
                  {t.pending && !t.text ? (
                    <p className="text-muted-foreground" data-testid="assistant-progress" aria-live="polite">
                      {t.tools?.length
                        ? (t.toolsDone ?? 0) >= t.tools.length
                          ? "Writing…"
                          : `${TOOL_LABEL[t.tools[t.tools.length - 1] ?? ""] ?? "Working"}…`
                        : "Thinking…"}
                    </p>
                  ) : null}
                  {t.text ? (
                    <div className="whitespace-pre-wrap break-words leading-relaxed text-foreground">
                      <Rich text={t.text} />
                      {t.pending ? (
                        <span aria-hidden="true" className="ml-0.5 inline-block animate-pulse text-muted-foreground">
                          ▍
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {t.link ? (
                    <Link href={t.link.href} prefetch={false} className="inline-flex min-h-11 w-fit items-center rounded-control bg-primary px-4 text-body font-medium text-primary-foreground">
                      {t.link.label}
                    </Link>
                  ) : null}
                  {t.error ? (
                    <Alert variant="alert">
                      <AlertDescription>{t.error}</AlertDescription>
                    </Alert>
                  ) : null}
                  {t.grounding?.status === "failed" ? (
                    <Badge variant="alert" className="self-start">
                      Unverified figure: {t.grounding.unverified.join(", ")}
                    </Badge>
                  ) : null}
                  {t.citations?.some((c) => c.kind === "email") ? <MailRows rows={t.citations.filter((c) => c.kind === "email")} onOpen={onOpenMail} /> : null}
                  {t.citations?.some((c) => c.kind !== "email") ? (
                    <ul className="flex flex-wrap gap-1.5" aria-label="Sources">
                      {groupCitations(t.citations.filter((c) => c.kind !== "email")).map((c, j) => {
                        const chip = (
                          <span className="inline-flex max-w-full items-center gap-1.5 rounded-control border border-border bg-background px-2 py-1 text-small text-muted-foreground">
                            <span className="font-medium text-foreground">{KIND_LABEL[c.kind] ?? c.kind}</span>
                            <span className="max-w-48 truncate">{c.label}</span>
                            {c.more ? null : (
                              <>
                                <span>· {asOfLabel(c.asOf, now)}</span>
                                <FreshnessBadge freshness={c.freshness} className="text-[10px]" />
                              </>
                            )}
                          </span>
                        );
                        return (
                          <li key={j} className="max-w-full">
                            {isInAppPath(c.url) ? (
                              <Link href={c.url} prefetch={false}>
                                {chip}
                              </Link>
                            ) : (
                              chip
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {interview ? <BrainInterview key={interviewKey} laneId={laneId} mode="chat" startAt={interview} /> : null}
      <div ref={endRef} />
      </div>
      <form
        onSubmit={onSubmit}
        className={compact ? "claire-form" : "sticky bottom-0 flex gap-2 bg-background py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"}
      >
        <label htmlFor={compact ? "claire-input" : "assistant-input"} className="sr-only">
          {compact ? `Ask ${ASSISTANT_NAME}` : "Ask the assistant"}
        </label>
        <input
          id={compact ? "claire-input" : "assistant-input"}
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={4000}
          enterKeyHint="send"
          placeholder={`Ask ${ASSISTANT_NAME}…`}
          className={compact ? "claire-input" : "min-w-0 flex-1 rounded-control border border-border bg-card px-3 py-2 text-body text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring sm:text-body"}
          readOnly={busy}
        />
        {compact ? (
          // The window's round button: an arrow to ask, a square to stop. The names stay "Ask" and "Stop".
          busy ? (
            <button type="button" aria-label="Stop" className="claire-send" onClick={() => abort.current?.abort()}>
              <svg aria-hidden="true" viewBox="0 0 24 24">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </button>
          ) : (
            <button type="submit" aria-label="Ask" className="claire-send" disabled={!input.trim()}>
              <svg aria-hidden="true" viewBox="0 0 24 24" className="ml-0.5">
                <path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" />
              </svg>
            </button>
          )
        ) : busy ? (
          <Button type="button" variant="outline" onClick={() => abort.current?.abort()}>
            Stop
          </Button>
        ) : (
          <Button type="submit" disabled={!input.trim()}>
            Ask
          </Button>
        )}
      </form>
      {compact ? <p className="claire-foot">AI assistant. It can make mistakes, and it only reads: it cannot send or change anything.</p> : null}
    </div>
  );
}
