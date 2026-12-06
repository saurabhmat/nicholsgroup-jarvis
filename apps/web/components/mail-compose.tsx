"use client";
// Reply, Reply all and Forward in the Mail page's reading pane (T-350, T-354; spec docs/specs/interface-round-2.md 3.4.1, 3.4.2 and 3.4.5). A button row under the mail's header; a button opens the composer inline, between the header and the body. Everything about the
// thread, the subject, the sending mailbox and the default recipients comes from the SERVER (`reply_context`, from mail metadata); this component sends the message id, the mode and the three things the person may edit (To, Cc, text).
//   Send = the approval: propose the exact lists and text, then approve the hash that came back, in one user step (rule 5: nothing here writes anywhere else; the route and the approvals module do). A fresh authenticator code may be
//   asked for: the text is kept in sessionStorage (the existing draft store, keyed by lane, user, message and mode) and the person comes back to `/{lane}/inbox/{id}?compose={mode}`.
// The composer never reads or re-renders the list: opening, closing, typing and sending change THIS component's state only (no router refresh, no navigation, no list fetch). The address parameter `?compose=` exists only for the return from the
// step-up (a full page load): it is read once (from the page's props) and taken off the address with `history.replaceState`, which Next keeps in sync without a server round trip.
// Hidden copies: Next keeps earlier routes' slots in the page, hidden. So no fixed element id (`useId`), and nothing here acts (no focus, no request, no draft write) while this component's own mail is not the one the address names.
// KEEP IN STEP: this send flow (propose, approve, step-up, outcomes, "unknown is never retried") is the same as `reply-drawer.tsx`'s on Home. The two are separate files on purpose (the drawer is in the group structure's pinned reply graph) and are NOT shared:
// a change to one must be made to the other (T-357: the Home drawer sends `baseHash` and handles `changed` the same way).
// FORWARD (T-354): a third mode. Nothing is filled in (To and Cc start empty), the subject is the server's fixed "Fwd: ...", Send calls `propose_forward` (the server builds the mailbox, subject and `forwardOf`), and the original's text is never read,
// shown or stored here: the line under the text box only names the sender and the date from metadata (the original is added by the provider's writer when the mail is sent). No "Draft with AI" for a forward.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle, Badge, Button, cn } from "@nichols/ui";
import { callApprovals, errorText, invalidAddresses, mailStepUpHref, splitAddresses, type DraftResult, type ReplyContext } from "@/lib/reply-client";
import { flagRecipients } from "@/lib/reply-flags";
import { commitmentNotice, commitmentsToCheck, etDate, etDateTime, senderName, stripPlaceholders, threadTime } from "@/lib/reply-text";
import { CHANGED_RELOAD_FAILED, DRAFTS_OFF_MESSAGE, FORWARD_ATTACHMENTS_NOTE, FORWARD_CHANGED, FORWARD_CHANGED_BCC, REPLY_CHANGED_BCC, REPLY_MESSAGES, resultMessage, UNKNOWN_MESSAGE, type ReplyOutcome } from "@/lib/reply-messages";
import { debounced } from "@/lib/reply-draft-store";
import { draftItem, mailComposeDrafts } from "@/lib/mail-compose-drafts";
import { addRecipients, derivesFromMail, sameLists } from "@/lib/recipients";
import type { ComposeMode } from "@/lib/reply";
import { CapabilityMessage } from "./approval-card";

const control =
  "min-h-11 w-full min-w-0 rounded-control border border-border bg-card px-3 py-2 text-body text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60";
const WRITE_DELAY_MS = 500;
const SENT_CHECKING = "Sent. The mailbox has not shown the sent copy yet; it is being checked.";

type Mode = ComposeMode;
const OWN_RECIPIENTS_NOTE = "A saved draft of this reply was opened with its own recipients.";
const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Whether the address names THIS mail of THIS company (`/{lane}/inbox/{id}`): a hidden earlier copy of the pane is not it. T-374: `mailBase` is the same address up to the id for a pane that is not the company's own
 * (the group Mail pane: `/group/inbox/{lane}`, built by the server from the member's own code); the whole path must equal it plus one part, the id. Without it: exactly the company's.
 */
export const isMyMailPath = (pathname: string, laneId: string, messageId: string, mailBase?: string): boolean => {
  const parts = pathname.split("?")[0]?.split("/").filter((p) => p !== "") ?? [];
  const base = (mailBase ?? `/${laneId}/inbox`).split("/").filter((p) => p !== "");
  return parts.length === base.length + 1 && base.every((b, i) => parts[i] === b) && decoded(parts[base.length] ?? "") === messageId;
};

// One load per mail and mode at a time (a double effect run never asks twice).
type Loaded = { ok: false; message: string } | { ok: true; ctx: ReplyContext };
const loading = new Map<string, Promise<Loaded>>();
function loadContext(laneId: string, messageId: string, mode: Mode): Promise<Loaded> {
  const k = `${laneId}:${messageId}:${mode}`;
  let p = loading.get(k);
  if (!p) {
    p = callApprovals(laneId, { action: "reply_context", messageId, mode, preview: false })
      .then((r): Loaded => {
        const ctx = r.status === 200 ? (r.data.context as ReplyContext | undefined) : undefined;
        return ctx && typeof ctx === "object" ? { ok: true, ctx } : { ok: false, message: errorText(r) };
      })
      .finally(() => loading.delete(k));
    loading.set(k, p);
  }
  return p;
}

export type MailComposeProps = {
  laneId: string;
  messageId: string;
  /** From the mail's metadata on the server (the composer asks again, with the sending mailbox, when it opens). */
  replyAll: { offered: boolean; reason: string | null };
  /** T-354: Reply (and so Reply all) is offered for this mail: false for a mail without a thread and for a no-reply sender (3.7). Default true. */
  reply?: boolean;
  /** T-354: the Forward button is drawn. Default false (the older callers). */
  forward?: boolean;
  /** The mode named by `?compose=` on this page's address (the return from the step-up); null otherwise. Read once. */
  initialMode: Mode | null;
  /** T-374: where this mail's address starts when the pane is not the company's own (`/group/inbox/{lane}`); the step-up comes back to `{mailBase}/{id}`. Default: the company's `/{lane}/inbox`. */
  mailBase?: string;
};

/** Keyed by the mail: another mail's props never inherit this one's open mode, fields or result (T-350 review). */
export function MailCompose(props: MailComposeProps) {
  return <MailComposeFor key={`${props.laneId}:${props.messageId}`} {...props} />;
}

function MailComposeFor({ laneId, messageId, replyAll, initialMode, mailBase, reply: replyOffered = true, forward: forwardOffered = false }: MailComposeProps) {
  const pathname = usePathname();
  const active = isMyMailPath(pathname, laneId, messageId, mailBase);
  // A hand-made `?compose=` for a mode that is not offered for this mail opens nothing.
  const [mode, setMode] = useState<Mode | null>(initialMode === "forward" ? (forwardOffered ? "forward" : null) : initialMode !== null && replyOffered ? initialMode : null);
  const stripped = useRef(false);
  // Take `?compose=` off the address once, without a server round trip. Only the copy that is the address's mail does it.
  useEffect(() => {
    if (!active || initialMode === null || stripped.current) return;
    stripped.current = true;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("compose")) {
        url.searchParams.delete("compose");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // the address stays as it is: harmless
    }
  }, [active, initialMode]);
  return (
    <section aria-label={forwardOffered && !replyOffered ? "Forward" : "Reply"} data-testid="mail-compose" className="contents">
      {/* T-361: the section takes no box of its own: its buttons sit in the open mail's header row (order-2) and the note and the composer under the body (order-9), by the pane's flex-wrap order. */}
      <div className="order-2 flex flex-wrap items-center gap-2">
        {replyOffered ? (
          <Button type="button" variant={mode === "reply" ? "default" : "outline"} size="sm" data-testid="mail-compose-reply" aria-pressed={mode === "reply"} onClick={() => setMode(mode === "reply" ? null : "reply")}>
            Reply
          </Button>
        ) : null}
        {replyOffered && replyAll.offered ? (
          <Button type="button" variant={mode === "reply_all" ? "default" : "outline"} size="sm" data-testid="mail-compose-reply-all" aria-pressed={mode === "reply_all"} onClick={() => setMode(mode === "reply_all" ? null : "reply_all")}>
            Reply all
          </Button>
        ) : null}
        {forwardOffered ? (
          <Button type="button" variant={mode === "forward" ? "default" : "outline"} size="sm" data-testid="mail-compose-forward" aria-pressed={mode === "forward"} onClick={() => setMode(mode === "forward" ? null : "forward")}>
            Forward
          </Button>
        ) : null}
      </div>
      {replyOffered && !replyAll.offered && replyAll.reason ? (
        <p data-testid="mail-compose-reply-all-note" className="order-9 basis-full text-small text-muted-foreground">
          {replyAll.reason}
        </p>
      ) : null}
      {mode !== null ? (
        <div className="order-9 min-w-0 basis-full">
          <ComposerPanel key={`${messageId}:${mode}`} laneId={laneId} messageId={messageId} mode={mode} active={active} mailBase={mailBase} onClose={() => setMode(null)} />
        </div>
      ) : null}
    </section>
  );
}

/** Editable address chips: an address is added with Enter, a comma, a space or when the field loses focus (Enter never sends); a chip is removed with its x or Backspace on an empty field. */
function RecipientField({ label, values, onAdd, onRemove, disabled, testId, placeholder }: { label: string; values: string[]; onAdd: (raw: string[]) => string[]; onRemove: (address: string) => void; disabled: boolean; testId: string; placeholder?: string }) {
  const id = useId();
  const [text, setText] = useState("");
  const [refused, setRefused] = useState<string[]>([]);
  // The parent applies the shared rule (lib/recipients.ts: lower-case, no duplicates, an address in To is not in Cc) and answers with the addresses it refused: the chips are exactly what is proposed.
  const commit = (raw: string) => {
    const typed = splitAddresses(raw);
    setText("");
    setRefused(typed.length > 0 ? onAdd(typed) : []);
  };
  return (
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-start gap-3">
      <label htmlFor={id} className="pt-3 text-small font-medium text-muted-foreground">
        {label}
      </label>
      <div className="flex min-w-0 flex-col gap-1">
      <div className={cn("flex min-h-11 min-w-0 flex-wrap items-center gap-1.5 rounded-control border border-border bg-card px-2 py-1.5 focus-within:ring-2 focus-within:ring-ring", disabled && "opacity-60")} data-testid={testId}>
        {values.map((a) => (
          <span key={a} data-testid={`${testId}-chip`} className={cn("inline-flex max-w-full items-center gap-1 rounded-control bg-muted px-2 py-0.5 text-small text-foreground", invalidAddresses([a]).length > 0 && "border border-alert")}>
            <span className="min-w-0 break-all">{a}</span>
            {disabled ? null : (
              <button type="button" aria-label={`Remove ${a}`} className="rounded px-1 text-muted-foreground hover:text-foreground" onClick={() => onRemove(a)}>
                <span aria-hidden>×</span>
              </button>
            )}
          </span>
        ))}
        <input
          id={id}
          data-testid={`${testId}-input`}
          className="min-w-[8rem] flex-1 bg-transparent px-1 py-1 text-body text-foreground placeholder:text-muted-foreground focus:outline-none"
          value={text}
          disabled={disabled}
          inputMode="email"
          autoComplete="off"
          placeholder={values.length === 0 ? placeholder : undefined}
          onChange={(e) => (/[\s,;]$/.test(e.target.value) ? commit(e.target.value) : setText(e.target.value))}
          onBlur={() => commit(text)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault(); // an Enter never sends: it only adds the address typed so far
              commit(text);
            } else if (e.key === "Backspace" && text === "" && values.length > 0) onRemove(values[values.length - 1] as string);
          }}
        />
      </div>
      {refused.length > 0 ? (
        <p data-testid={`${testId}-refused`} role="status" className="text-small text-alert-foreground">
          Already in the list: {refused.join(", ")}
        </p>
      ) : null}
      </div>
    </div>
  );
}

function ComposerPanel({ laneId, messageId, mode, active, mailBase, onClose }: { laneId: string; messageId: string; mode: Mode; active: boolean; mailBase: string | undefined; onClose: () => void }) {
  const router = useRouter();
  const uid = useId();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState<"send" | "draft" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ outcome: ReplyOutcome | "checking"; text: string } | null>(null);
  const [ask, setAsk] = useState(false);
  const [pendingElsewhere, setPendingElsewhere] = useState(false); // a forward of this mail already waits on the Approvals page
  const [confirmed, setConfirmed] = useState(false);
  const [aiText, setAiText] = useState("");
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [ownNote, setOwnNote] = useState(false); // a saved draft was opened with its own recipients (not this mode's defaults)
  const sending = useRef(false);
  const reloadFailed = useRef(false); // after `changed` whose reload failed: Send stays off until the composer is closed and opened again
  const [reloadFailedShown, setReloadFailed] = useState(false);
  // The hash of the pending proposal this composer loaded (null: none). Sent with every propose: the server refuses (`changed`) if the pending proposal is not that one, so Send never approves what the person did not see.
  const baseHash = useRef<string | null>(null);
  const unwritten = useRef<{ to: string[]; cc: string[]; body: string } | null>(null); // edits not yet written to the tab
  const done = useRef(false); // the context was loaded and applied: a copy shown again (Activity) never reloads over the person's text
  const activeRef = useRef(active);
  const [target] = useState<{ current: { userId: string; version: string; keep: boolean } | null }>(() => ({ current: null }));
  const item = draftItem(messageId, mode);
  const [writer] = useState(() =>
    debounced((f: { to: string[]; cc: string[]; body: string }) => {
      const t = target.current;
      // Nothing is written by a copy whose mail is not the address's mail, nor when the company does not store drafts (rule 6).
      if (t?.keep && activeRef.current) unwritten.current = null;
      if (t?.keep && activeRef.current) mailComposeDrafts.write(laneId, t.userId, item, { to: f.to.join(", "), cc: f.cc.join(", "), body: f.body, serverVersion: t.version });
    }, WRITE_DELAY_MS),
  );
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // Load once, when this panel is first the address's mail (a hidden copy asks nothing).
  useEffect(() => {
    if (!active || done.current) return;
    let alive = true;
    void loadContext(laneId, messageId, mode).then((l) => {
      if (!alive) return;
      done.current = true;
      setLoaded(l);
      if (!l.ok) return;
      const c = l.ctx;
      target.current = { userId: c.userId, version: c.proposal?.hash ?? "none", keep: c.storesDrafts };
      baseHash.current = c.proposal?.hash ?? null;
      // A pending saved draft (not an email.send) is not this composer's to edit or send: it is not loaded into the fields.
      const fromProposal = c.proposal && !c.otherDraft ? { to: c.proposal.to, cc: c.proposal.cc, body: c.proposal.bodyText } : null;
      const stored = c.storesDrafts ? mailComposeDrafts.read(laneId, c.userId, item) : null;
      if (!c.storesDrafts) mailComposeDrafts.remove(laneId, c.userId, item); // nothing is kept when the company does not store drafts
      // The kept text is the person's own: it is restored when it was made against the draft the server still has, and also when that draft is gone meanwhile (it expired during the step-up) and no other one exists.
      if (stored && (stored.serverVersion === target.current.version || c.proposal === null)) {
        setTo(splitAddresses(stored.to));
        setCc(splitAddresses(stored.cc));
        setBody(stored.body);
        setRestored(true);
      } else {
        if (stored) mailComposeDrafts.remove(laneId, c.userId, item); // made against a draft the server no longer has
        if (fromProposal) {
          const pending = { to: fromProposal.to, cc: fromProposal.cc };
          if (mode === "reply_all" && !sameLists(pending, c.defaults) && sameLists(pending, c.replyDefaults)) {
            // A saved plain Reply whose people the person never changed: Reply all means Reply all's people, with the saved text.
            setTo(c.defaults.to);
            setCc(c.defaults.cc);
          } else {
            setTo(pending.to);
            setCc(pending.cc);
            if (mode !== "forward" && !sameLists(pending, c.defaults)) setOwnNote(true); // the person chose these people: never silently dropped (a forward has no default people)
          }
          setBody(fromProposal.body);
        } else {
          setTo(c.defaults.to);
          setCc(c.defaults.cc);
          setBody("");
        }
      }
    });
    return () => {
      alive = false; // a React strict-mode re-run starts the load again (the request itself is shared)
    };
  }, [active, laneId, messageId, mode, item, target]);

  // The text typed so far is written when the page goes away.
  useEffect(() => {
    const flush = () => writer.flush();
    const onHidden = () => {
      if (document.visibilityState === "hidden") writer.flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [writer]);
  // The copy stops being the address's mail (the person navigates away) or the composer closes: the edits not yet written are written now, with the values they had, so the last keystrokes are not lost.
  useEffect(() => {
    if (!active) return;
    return () => {
      const f = unwritten.current;
      const t = target.current;
      writer.cancel();
      unwritten.current = null;
      if (f && t?.keep) mailComposeDrafts.write(laneId, t.userId, item, { to: f.to.join(", "), cc: f.cc.join(", "), body: f.body, serverVersion: t.version });
    };
  }, [active, writer, laneId, item, target]);

  const ctx = loaded?.ok ? loaded.ctx : null;
  // After the load the cursor goes to the text, only in the copy the person is looking at.
  useEffect(() => {
    if (ctx && active) bodyRef.current?.focus();
    // once per load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx]);
  useEffect(() => {
    if (result && active) resultRef.current?.focus();
  }, [result, active]);

  const forwarding = mode === "forward";
  const usable = ctx !== null && (mode !== "reply_all" || ctx.replyAll.offered);
  const finished = result !== null && result.outcome !== "failed";
  const refused = ctx ? (!ctx.storesDrafts ? DRAFTS_OFF_MESSAGE : ctx.otherDraft ? REPLY_MESSAGES.save_draft_pending : ctx.blocked ? REPLY_MESSAGES.check_sent_first : null) : null;
  const flags = ctx ? flagRecipients({ to, cc, bcc: ctx.proposal && !ctx.otherDraft ? ctx.proposal.bcc : [] }, ctx.internalDomains) : [];
  // The same rule as the server's `derivedFromRetrieved` (lib/recipients.ts): any address in To or Cc that came from the mail's headers keeps the note.
  const fromEmail = ctx ? (ctx.proposal && !ctx.otherDraft ? ctx.proposal.derivedFromRetrieved : true) && derivesFromMail({ to, cc }, ctx.defaults) : false;
  const bcc = ctx?.proposal && !ctx.otherDraft ? ctx.proposal.bcc : [];
  const sendDisabled = !ctx || !usable || busy !== null || reloadFailedShown || refused !== null || finished || !ctx.send.enabled;
  const commitment = useMemo(() => commitmentNotice(commitmentsToCheck(body, aiText)), [body, aiText]);
  const who = ctx ? senderName(ctx.replyingTo) : null;
  const sentAt = ctx ? threadTime(ctx.receivedAt) : null;

  const edit = (next: { to?: string[]; cc?: string[]; body?: string }) => {
    const f = { to: next.to ?? to, cc: next.cc ?? cc, body: next.body ?? body };
    if (next.to) setTo(next.to);
    if (next.cc) setCc(next.cc);
    if (next.body !== undefined) setBody(next.body);
    setError(null);
    unwritten.current = f;
    writer.call(f);
  };
  const addTo = (field: "to" | "cc", raw: string[]): string[] => {
    const r = addRecipients(field, { to, cc }, raw);
    edit({ to: r.lists.to, cc: r.lists.cc });
    return r.refused;
  };
  const removeFrom = (field: "to" | "cc", address: string) => edit(field === "to" ? { to: to.filter((a) => a !== address) } : { cc: cc.filter((a) => a !== address) });
  const dropLocalCopy = () => {
    writer.cancel();
    unwritten.current = null;
    const t = target.current;
    if (t) mailComposeDrafts.remove(laneId, t.userId, item);
  };

  function invalid(): string | null {
    if (to.length === 0) return "Add at least one recipient in To.";
    if (invalidAddresses([...to, ...cc]).length > 0) return "One of the addresses is not valid. Check To and Cc.";
    if (body.trim() === "") return forwarding ? "Write your message first." : "Write your reply first.";
    return null;
  }

  function requestSend() {
    if (ctx?.alreadySent && !confirmed) return setAsk(true);
    void send(confirmed);
  }

  async function send(confirmResend: boolean) {
    if (sending.current || reloadFailed.current) return; // a double click is one send
    const bad = invalid();
    if (bad) return setError(bad);
    sending.current = true;
    setBusy("send");
    setError(null);
    setPendingElsewhere(false);
    try {
      // 1. The exact lists and text become the proposal (a new version if it changed, the same one if not): its hash is what is approved.
      // A forward has its own action: the server builds the mailbox, the "Fwd:" subject and `forwardOf` itself (the client names only the message, the people and the text).
      const p = await callApprovals(laneId, forwarding ? { action: "propose_forward", messageId, to, cc, bodyText: body, baseHash: baseHash.current } : { action: "propose_reply", messageId, mode, to, cc, bodyText: body, baseHash: baseHash.current, ...(confirmResend ? { confirmResend: true } : {}) });
      if (p.status === 409 && p.data.error === "changed") {
        // The pending proposal is not the one this composer loaded (a briefing draft appeared, or it was edited on the Approvals page, perhaps with a Bcc): reload what is there and approve nothing in this request.
        // (`loadContext` asks with `preview: false`: the mail's body is not read again.)
        const fresh = await loadContext(laneId, messageId, mode);
        if (fresh.ok) {
          setLoaded(fresh);
          baseHash.current = fresh.ctx.proposal?.hash ?? null;
          if (target.current) target.current.version = fresh.ctx.proposal?.hash ?? "none";
          const hidden = !!fresh.ctx.proposal && !fresh.ctx.otherDraft && fresh.ctx.proposal.bcc.length > 0;
          setError(forwarding ? (hidden ? FORWARD_CHANGED_BCC : FORWARD_CHANGED) : hidden ? REPLY_CHANGED_BCC : REPLY_MESSAGES.changed);
        } else {
          // The screen still shows the old version: Send stays off until the composer is closed and opened again.
          reloadFailed.current = true;
          setReloadFailed(true);
          setError(CHANGED_RELOAD_FAILED);
        }
        return;
      }
      if (p.status !== 200 || typeof p.data.id !== "string" || typeof p.data.hash !== "string") {
        setPendingElsewhere(p.data.error === "forward_already_pending");
        setError(errorText(p));
        return;
      }
      const { id, hash } = p.data as { id: string; hash: string };
      if (target.current) target.current.version = hash; // later edits are made against this version
      baseHash.current = hash;
      // 2. Approve that hash and carry it out once.
      const a = await callApprovals(laneId, { action: "approve", id, hashSeen: hash });
      if (a.status === 403 && a.data.error === "step_up_required") {
        // The server already holds exactly this text; the local copy matches that version.
        writer.cancel();
        unwritten.current = null;
        if (target.current?.keep) mailComposeDrafts.write(laneId, target.current.userId, item, { to: to.join(", "), cc: cc.join(", "), body, serverVersion: hash });
        router.push(mailStepUpHref(laneId, messageId, mode, mailBase));
        return;
      }
      if (a.status === 200 && (a.data.outcome === "sent" || a.data.outcome === "failed" || a.data.outcome === "unknown")) {
        const outcome = a.data.outcome;
        // The mailbox accepted the send and the sent copy is not visible yet: "Sent, checking", never a second send.
        if (outcome === "unknown" && a.data.status === "sent_unverified") setResult({ outcome: "checking", text: SENT_CHECKING });
        else setResult({ outcome, text: resultMessage(outcome, typeof a.data.failureCode === "string" ? a.data.failureCode : null) });
        if (outcome !== "failed") dropLocalCopy();
        else {
          // Nothing went out and that proposal is over (its text is purged): the next Send proposes afresh, against "no pending proposal".
          baseHash.current = null;
          if (target.current) target.current.version = "none";
        }
        return;
      }
      // No answer (network, a timeout) or a server error: the send may have reached the mailbox. Never a blind retry.
      if (a.status === 0 || a.status >= 500) {
        setResult({ outcome: "unknown", text: UNKNOWN_MESSAGE });
        dropLocalCopy();
        return;
      }
      setError(errorText(a));
    } finally {
      sending.current = false;
      setBusy(null);
    }
  }

  async function draftWithAi() {
    if (!ctx || busy !== null) return;
    setBusy("draft");
    setAiMessage(null);
    try {
      const r = await callApprovals(laneId, { action: "draft_reply", messageId });
      const d = r.status === 200 ? (r.data.draft as DraftResult | undefined) : undefined;
      if (d && (d.status === "ready" || d.status === "awaiting_input")) {
        const s = d.status === "ready" ? stripPlaceholders(d.text) : { text: "", removed: 0 };
        setAiText(s.text);
        edit({ body: s.text });
        if (d.status === "awaiting_input") setAiMessage("The draft needed a figure or date that is not in the mail, so it is left for you to write.");
      } else setAiMessage(errorText(r));
    } finally {
      setBusy(null);
    }
  }

  const live = result ? result.text : busy === "send" ? "Sending." : busy === "draft" ? "Drafting a reply." : loaded === null ? "Loading." : "";
  const modeName = mode === "reply_all" ? "Reply all" : forwarding ? "Forward" : "Reply";
  return (
    <div data-testid="mail-compose-panel" data-mode={mode} aria-busy={busy !== null || loaded === null} className="flex flex-col gap-3 rounded-card border border-border bg-card p-4 sm:p-5">
      <p role="status" aria-live="polite" className="sr-only">
        {live}
      </p>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-heading text-card-title font-semibold text-primary">{who && !forwarding ? `${modeName} to ${who}` : modeName}</h3>
        <Button type="button" variant="ghost" size="sm" data-testid="mail-compose-close" onClick={onClose} disabled={busy === "send"}>
          Close
        </Button>
      </div>
      {loaded === null ? (
        <p className="text-body text-muted-foreground">Loading...</p>
      ) : !loaded.ok ? (
        <Alert variant="alert" role="alert">
          <AlertDescription>{loaded.message}</AlertDescription>
        </Alert>
      ) : ctx && !usable ? (
        <p data-testid="mail-compose-not-offered" className="text-small text-muted-foreground">
          {ctx.replyAll.reason ?? REPLY_MESSAGES.reply_all_not_offered}
        </p>
      ) : ctx ? (
        <>
          {sentAt && !forwarding ? (
            <p className="text-small text-muted-foreground">
              Replying to <span className="font-semibold text-foreground">{who ?? ctx.replyingTo}</span> · {sentAt}
            </p>
          ) : null}
          {restored ? (
            <p data-testid="mail-compose-restored" className="text-small text-muted-foreground">
              Your unsent text was restored.
            </p>
          ) : null}
          {ctx.alreadySent ? (
            <Alert variant="alert" role="note" data-testid="mail-compose-already-sent">
              <AlertTitle>You already replied to this conversation on {etDate(ctx.alreadySent.at) ?? "an earlier date"}</AlertTitle>
              <AlertDescription>Sending again needs a second click to confirm.</AlertDescription>
            </Alert>
          ) : null}
          {ctx.proposal ? (
            <p className="text-small text-muted-foreground">
              A saved draft was opened. Version {ctx.proposal.hash.slice(0, 8)} · Expires {etDateTime(ctx.proposal.expiresAt) ?? "soon"}
            </p>
          ) : null}
          <RecipientField label="To" values={to} onAdd={(raw) => addTo("to", raw)} onRemove={(a) => removeFrom("to", a)} disabled={finished} testId="mail-compose-to" />
          {fromEmail ? (
            <Alert variant="alert" role="note" data-testid="mail-compose-derived">
              <AlertTitle>Recipients came from an email</AlertTitle>
              <AlertDescription>Check the recipients before sending. Text inside an email never approves anything.</AlertDescription>
            </Alert>
          ) : null}
          <RecipientField label="Cc" values={cc} onAdd={(raw) => addTo("cc", raw)} onRemove={(a) => removeFrom("cc", a)} disabled={finished} testId="mail-compose-cc" placeholder="Add people" />
          {bcc.length > 0 ? (
            <p data-testid="mail-compose-bcc" className="text-small text-foreground">
              Bcc: {bcc.join(", ")} (added on the Approvals page)
            </p>
          ) : null}
          {ownNote ? (
            <p data-testid="mail-compose-own-recipients" className="text-small text-muted-foreground">
              {OWN_RECIPIENTS_NOTE}
            </p>
          ) : null}
          {flags.length > 0 ? (
            <ul data-testid="mail-compose-flags" aria-label="Recipients to check" className="flex flex-col gap-1 text-small">
              {flags.map((f) => (
                <li key={`${f.field}:${f.address}`} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-all font-medium text-foreground">{f.address}</span>
                  {f.flags.includes("external") ? <Badge variant="alert">Outside your company</Badge> : null}
                  {f.flags.includes("bcc") ? <Badge variant="alert">Hidden copy (Bcc)</Badge> : null}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-3">
            <label htmlFor={`${uid}-subject`} className="text-small font-medium text-muted-foreground">
              Subject
            </label>
            <input id={`${uid}-subject`} data-testid="mail-compose-subject" className={cn(control, "border-transparent bg-muted")} value={ctx.subject} readOnly aria-describedby={`${uid}-subject-note`} />
          </div>
          <p id={`${uid}-subject-note`} className="sr-only">
            {forwarding ? "A forward keeps its subject." : "A reply keeps its subject so it stays in the same conversation."}
          </p>
          <label htmlFor={`${uid}-body`} className="text-small font-semibold text-muted-foreground">
            {forwarding ? "Your message" : "Your reply"}
          </label>
          <textarea ref={bodyRef} id={`${uid}-body`} data-testid="mail-compose-body" className={cn(control, "min-h-40 font-sans sm:min-h-52")} rows={8} value={body} onChange={(e) => edit({ body: e.target.value })} disabled={finished} maxLength={100000} />
          {forwarding ? (
            <p data-testid="mail-compose-forward-note" className="text-small text-muted-foreground">
              The original mail (from {who ?? ctx.replyingTo}, {sentAt ?? "date unknown"}) is added below your text when it is sent. {FORWARD_ATTACHMENTS_NOTE}
            </p>
          ) : null}
          {commitment ? (
            <p data-testid="mail-compose-commitment" role="note" className="rounded-control border border-gold bg-alert-surface px-3 py-2 text-small text-alert-foreground">
              {commitment}
            </p>
          ) : null}
          {!forwarding && ctx.aiAllowed && !ctx.proposal && !ctx.blocked && !finished ? (
            <div>
              <Button type="button" variant="outline" size="sm" data-testid="mail-compose-ai" disabled={busy !== null} onClick={() => void draftWithAi()}>
                {busy === "draft" ? "Drafting..." : "Draft with AI"}
              </Button>
            </div>
          ) : null}
          {aiMessage ? (
            <p data-testid="mail-compose-ai-message" className="text-small text-muted-foreground">
              {aiMessage}
            </p>
          ) : null}
          {!ctx.send.enabled && ctx.send.message ? (
            <p data-testid="mail-compose-disabled-reason" className="text-small text-alert-foreground">
              <CapabilityMessage message={ctx.send.message} href={ctx.send.settingsHref} />
            </p>
          ) : null}
          {refused ? (
            <p data-testid="mail-compose-refused" className="text-small text-alert-foreground">
              {refused}
            </p>
          ) : null}
          {ask ? (
            <Alert variant="alert" role="note" data-testid="mail-compose-confirm-resend">
              <AlertTitle>You already replied to this conversation</AlertTitle>
              <AlertDescription>
                <span className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    data-testid="mail-compose-confirm-resend-button"
                    onClick={() => {
                      setAsk(false);
                      setConfirmed(true);
                      void send(true);
                    }}
                  >
                    Send another reply
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setAsk(false)}>
                    Cancel
                  </Button>
                </span>
              </AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <Alert variant="alert" role="alert" data-testid="mail-compose-error">
              <AlertDescription>
                {error}
                {pendingElsewhere ? (
                  <>
                    {" "}
                    <Link data-testid="mail-compose-approvals-link" href={`/${laneId}/approvals`} className="font-medium underline underline-offset-2">
                      Open Approvals
                    </Link>
                  </>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {result ? (
            <p ref={resultRef} tabIndex={-1} data-testid="mail-compose-result" data-outcome={result.outcome} className={cn("text-small font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", result.outcome === "sent" || result.outcome === "checking" ? "text-success" : "text-alert-foreground")}>
              {forwarding && result.outcome === "failed" ? <strong className="font-semibold">Not sent. </strong> : null}
              {result.text}
            </p>
          ) : null}
          <div className="flex flex-col gap-2 pb-[env(safe-area-inset-bottom)]">
            <p data-testid="mail-compose-sends-as" className="text-small text-muted-foreground">
              Sends as <span className="font-semibold text-foreground">{ctx.mailbox}</span>. Send emails this exact text{forwarding ? ", with the original mail below it," : ""} to these people{bcc.length > 0 ? ` and, as a hidden copy, to ${bcc.join(", ")}` : ""} from {ctx.mailbox} (logged). Nothing is sent until you press Send.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" data-testid="mail-compose-send" className="min-w-40 flex-1 sm:flex-none" disabled={sendDisabled} onClick={requestSend}>
                {busy === "send" ? "Sending..." : "Send"}
              </Button>
              {ctx.proposal ? (
                <Link href={`/${laneId}/approvals#action-${ctx.proposal.id}`} className="self-center text-small font-medium text-foreground underline underline-offset-2">
                  See it in Approvals
                </Link>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
