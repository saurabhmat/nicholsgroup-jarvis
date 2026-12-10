"use client";
// The "Your Signal" card of Settings -> Connections (T-394; docs/specs/signal.md 9.3): the person's OWN Signal connection in this company, the Link button and the QR flow, and Disconnect. An administrator
// who is not the owner of a connection sees health only (how many connections and how many need attention): never an account id, a number hint or a name of another person.
// The flow: Link -> POST .../texts/link {start} (a fresh authenticator step-up is needed; without one a link to the authenticator page is shown) -> the QR picture (drawn here, in the browser) with the
// steps and a countdown -> GET .../texts/link?connection=&attempt= every 2 seconds for at most 3 minutes -> linked (the row is read again), or "The code expired. Try again." The link address lives in this
// component's state while the code is shown and is dropped when the flow ends, the person cancels or the page is left. Every sentence is chosen here from a fixed code.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, Badge, Button } from "@nichols/ui";
import type { YourSignalView } from "@/lib/signal-connection";
import { POLL_MAX_MS, POLL_MS, SIGNAL_LINK_TEXT, SIGNAL_POLL_TEXT, type SignalLinkCode } from "@/lib/signal-action-text";
import { ConnectionRow, when } from "./connection-rows";
import { SignalQr } from "./signal-qr";

type Message = { tone: "ok" | "error"; text: string } | null;
type Flow = { phase: "idle" } | { phase: "scanning"; connectionId: string; attemptId: string; uri: string; startedAt: number };
const linkText = (code: unknown): string => (typeof code === "string" && code in SIGNAL_LINK_TEXT ? SIGNAL_LINK_TEXT[code as SignalLinkCode] : SIGNAL_LINK_TEXT.unavailable);

export function SignalLinkFlow({ laneId, onLinked, onEnded }: { laneId: string; onLinked: (hint: string | null) => void; onEnded: (text: string) => void }) {
  const [flow, setFlow] = useState<Flow>({ phase: "idle" });
  const [left, setLeft] = useState(POLL_MAX_MS / 1000);
  const [phoneHint, setPhoneHint] = useState(false);
  const alive = useRef(true);
  const url = `/api/lanes/${encodeURIComponent(laneId)}/texts/link`;
  useEffect(() => {
    alive.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the device (touch, width) once after mount, never during render
    setPhoneHint(typeof navigator !== "undefined" && navigator.maxTouchPoints > 0 && typeof window !== "undefined" && window.innerWidth < 768);
    return () => {
      alive.current = false;
    };
  }, []);

  const end = useCallback(
    (text: string) => {
      setFlow({ phase: "idle" }); // the link address is dropped here
      onEnded(text);
    },
    [onEnded],
  );

  useEffect(() => {
    if (flow.phase !== "scanning") return;
    const { connectionId, attemptId, startedAt } = flow;
    let stopped = false;
    let inFlight = false;
    const tick = setInterval(async () => {
      if (stopped || inFlight) return;
      const elapsed = Date.now() - startedAt;
      setLeft(Math.max(0, Math.ceil((POLL_MAX_MS - elapsed) / 1000)));
      if (elapsed >= POLL_MAX_MS) {
        stopped = true;
        void fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel", connection_id: connectionId }), cache: "no-store", credentials: "same-origin" }).catch(() => undefined);
        if (alive.current) end(SIGNAL_POLL_TEXT.expired);
        return;
      }
      inFlight = true;
      try {
        const res = await fetch(`${url}?connection=${encodeURIComponent(connectionId)}&attempt=${encodeURIComponent(attemptId)}`, { cache: "no-store", credentials: "same-origin" });
        const body = (await res.json().catch(() => ({}))) as { state?: unknown; number_hint?: unknown; error?: unknown };
        if (stopped || !alive.current) return;
        if (!res.ok) {
          stopped = true;
          end(linkText(body.error));
        } else if (body.state === "linked") {
          stopped = true;
          setFlow({ phase: "idle" });
          onLinked(typeof body.number_hint === "string" ? body.number_hint : null);
        } else if (body.state === "expired" || body.state === "failed") {
          stopped = true;
          end(SIGNAL_POLL_TEXT[body.state]);
        }
      } catch {
        /* a failed poll is tried again at the next tick, until the time is up */
      } finally {
        inFlight = false;
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(tick);
    };
  }, [flow, url, end, onLinked]);

  async function start() {
    onEnded("");
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start" }), cache: "no-store", credentials: "same-origin" });
      const body = (await res.json().catch(() => ({}))) as { state?: unknown; connection_id?: unknown; attempt_id?: unknown; link_uri?: unknown; error?: unknown };
      if (!alive.current) return;
      if (res.ok && body.state === "started" && typeof body.connection_id === "string" && typeof body.attempt_id === "string" && typeof body.link_uri === "string") {
        setLeft(POLL_MAX_MS / 1000);
        setFlow({ phase: "scanning", connectionId: body.connection_id, attemptId: body.attempt_id, uri: body.link_uri, startedAt: Date.now() });
      } else onEnded(linkText(body.error));
    } catch {
      if (alive.current) onEnded(SIGNAL_LINK_TEXT.unavailable);
    }
  }
  async function cancel() {
    if (flow.phase !== "scanning") return;
    const id = flow.connectionId;
    setFlow({ phase: "idle" });
    void fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel", connection_id: id }), cache: "no-store", credentials: "same-origin" }).catch(() => undefined);
    onEnded(SIGNAL_LINK_TEXT.cancelled);
  }

  if (flow.phase === "scanning") {
    return (
      <div className="flex max-w-md flex-col gap-3" data-testid="signal-link-scanning">
        <SignalQr uri={flow.uri} />
        <ol className="list-decimal pl-5 text-small" data-testid="signal-link-steps">
          <li>On your phone: Signal, Settings, Linked devices, +, then scan this code.</li>
          <li>Keep this page open until it says Linked.</li>
        </ol>
        <p className="text-small text-muted-foreground" data-testid="signal-link-countdown" aria-live="off">
          The code works for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} more.
        </p>
        <p className="text-small text-muted-foreground" data-testid="signal-link-on-phone">
          You cannot scan a code on the same phone that shows it. If this page is open on that phone, open the portal on a computer to link.
        </p>
        <div>
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {phoneHint ? (
        <p className="text-small text-muted-foreground" data-testid="signal-link-phone-notice">
          This looks like a phone. To link it, open the portal on a computer and scan the code with this phone.
        </p>
      ) : null}
      <div>
        <Button variant="default" onClick={start}>
          Link your Signal
        </Button>
      </div>
    </div>
  );
}

export function YourSignalRow({ laneId, view }: { laneId: string; view: YourSignalView }) {
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  const [confirmOff, setConfirmOff] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [afterDisconnect, setAfterDisconnect] = useState(false);
  const reauth = `/mfa?reauth=1&next=${encodeURIComponent(`/${laneId}/settings`)}`;
  const url = `/api/lanes/${encodeURIComponent(laneId)}/texts/link`;
  const mine = view.mine;
  const first = mine[0];

  const onLinked = useCallback(
    (hint: string | null) => {
      setMessage({ tone: "ok", text: hint ? `Linked as the Signal account ending in ${hint}.` : "Linked." });
      router.refresh();
    },
    [router],
  );
  const onEnded = useCallback((text: string) => setMessage(text === "" ? null : { tone: text === SIGNAL_LINK_TEXT.cancelled ? "ok" : "error", text }), []);

  async function disconnect(id: string) {
    setBusy(true);
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "disconnect", connection_id: id }), cache: "no-store", credentials: "same-origin" });
      const body = (await res.json().catch(() => ({}))) as { state?: unknown; error?: unknown };
      if (res.ok && body.state === "disconnected") {
        setConfirmOff(null);
        setAfterDisconnect(true);
        setMessage({ tone: "ok", text: SIGNAL_LINK_TEXT.disconnected });
        router.refresh();
      } else setMessage({ tone: "error", text: linkText(body.error) });
    } catch {
      setMessage({ tone: "error", text: SIGNAL_LINK_TEXT.unavailable });
    } finally {
      setBusy(false);
    }
  }

  // ---- the line each state shows
  let account: React.ReactNode;
  let badge: React.ReactNode;
  if (first) {
    account = <span>Linked as the Signal account ending in {first.numberHint ?? "??"}</span>;
    badge = first.state === "unlinked_from_phone" ? <Badge variant="alert">Unlinked from your phone</Badge> : first.state === "needs_attention" ? <Badge variant="alert">Connected, with problems</Badge> : <Badge variant="success">Linked</Badge>;
  } else if (view.paused) {
    account = <span className="text-muted-foreground">Signal is paused for this company.</span>;
    badge = <Badge variant="muted">Paused</Badge>;
  } else if (!view.mayLink) {
    account = <span className="text-muted-foreground">{view.health ? "Health only: you cannot link in this company." : "Signal is not available for your role in this company."}</span>;
    badge = <Badge variant="muted">Not available</Badge>;
  } else {
    account = <span className="text-muted-foreground">Not linked</span>;
    badge = <Badge variant="muted">Not linked</Badge>;
  }

  const canLink = view.mayLink && !view.paused && (!view.atLimit || first?.state === "unlinked_from_phone") && view.stepUpFresh;
  const needStepUp = view.mayLink && !view.paused && !view.stepUpFresh && (!view.atLimit || first?.state === "unlinked_from_phone");
  const actions = (
    <div className="flex flex-col gap-3" data-testid="signal-your-actions">
      {view.unavailable ? <span className="text-small text-muted-foreground">Status unavailable</span> : null}
      {canLink && !view.unavailable ? <SignalLinkFlow laneId={laneId} onLinked={onLinked} onEnded={onEnded} /> : null}
      {needStepUp ? (
        <p className="text-small text-muted-foreground" data-testid="signal-your-step-up">
          To link, first{" "}
          <a href={reauth} className="font-medium text-foreground underline underline-offset-4">
            confirm with your authenticator code
          </a>
          .
        </p>
      ) : null}
      {view.mayLink && !view.paused && view.atLimit && first?.state !== "unlinked_from_phone" ? (
        <p className="text-small text-muted-foreground" data-testid="signal-your-limit">
          {SIGNAL_LINK_TEXT.limit}
        </p>
      ) : null}
      {mine.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {mine.map((m) => (
            <Button key={m.id} variant="outline" disabled={busy} onClick={() => setConfirmOff(m.id)}>
              Disconnect
            </Button>
          ))}
        </div>
      ) : null}
      {confirmOff ? (
        <div role="dialog" aria-modal="false" aria-label="Disconnect Signal?" data-testid="signal-disconnect-confirm" className="flex max-w-md flex-col gap-3 rounded-card border border-border bg-card p-4 text-small text-card-foreground">
          <p className="text-body font-medium text-foreground">Disconnect Signal?</p>
          <p>The bridge forgets your account and the portal deletes the Signal messages it kept for you. Only your phone really ends the link: afterwards remove &quot;Nichols Portal&quot; there (Signal, Settings, Linked devices).</p>
          <div className="flex gap-2">
            <Button variant="default" disabled={busy} onClick={() => disconnect(confirmOff)}>
              Disconnect
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirmOff(null)}>
              Keep
            </Button>
          </div>
        </div>
      ) : null}
      <div role="status" aria-live="polite">
        {message ? (
          <Alert variant={message.tone === "ok" ? "success" : "alert"} role="none">
            <AlertDescription>{message.text}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </div>
  );

  return (
    <ConnectionRow
      testId="your-signal"
      provider="Your Signal"
      sub="Your own messages, only you can see them"
      account={account}
      status={badge}
      lastSync={first?.linkedAt ? `Linked ${when(first.linkedAt)}` : afterDisconnect ? "Disconnected" : "Not linked"}
      actions={actions}
      note={
        <div className="flex flex-col gap-1">
          {first?.state === "unlinked_from_phone" ? (
            <p className="text-small text-muted-foreground" data-testid="signal-your-unlinked">
              Signal was unlinked from your phone. Link it again to receive new messages.
            </p>
          ) : null}
          {view.health ? (
            <p className="text-small text-muted-foreground" data-testid="signal-your-health">
              {view.health.total === 0 ? "No one has linked Signal in this company yet." : `${view.health.total} Signal connection${view.health.total === 1 ? "" : "s"} in this company, ${view.health.needAttention === 0 ? "none needs attention" : `${view.health.needAttention} need${view.health.needAttention === 1 ? "s" : ""} attention`}.`}
            </p>
          ) : null}
        </div>
      }
    />
  );
}
