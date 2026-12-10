"use client";
// The "Signal bridge" card of Settings -> Connections (T-394; docs/specs/signal.md 9.3): for owner and admin_technical. It shows the bridge's id and address from the company's settings, whether the
// secrets exist and since when, and Create secrets / Replace secrets / Remove / Check now. Create and Replace make the pair on the server and show each value ONCE, beside its variable name, with a Copy
// button and the reminders (SIGNAL_LANES, the hosting service's Variables page and nowhere else, sealed there, Deploy). The two values live in this component's state only: never in the address, the page's
// HTML, a cookie or local storage; they are cleared by "I have copied them" and when the page is left. A reload shows only "Secrets created" and when. Without a fresh authenticator step-up the buttons
// are replaced by a link to the authenticator page (/mfa?reauth=1), which comes back to Settings. The sentence shown after an action is chosen here from the route's fixed code.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, Badge, Button } from "@nichols/ui";
import type { SignalBridgeView } from "@/lib/signal-connection";
import { SIGNAL_BRIDGE_STATE_TEXT, SIGNAL_BRIDGE_TEXT, type SignalBridgeCode } from "@/lib/signal-action-text";
import { ConnectionRow, when } from "./connection-rows";

type Reading = NonNullable<SignalBridgeView["reading"]>;
type Shown = { kind: "created" | "replaced"; to: string; from: string };
type Message = { tone: "ok" | "error"; text: string } | null;
const textOf = (code: unknown): string => (typeof code === "string" && code in SIGNAL_BRIDGE_TEXT ? SIGNAL_BRIDGE_TEXT[code as SignalBridgeCode] : SIGNAL_BRIDGE_TEXT.unavailable);

/** The one line of state a reading gives, as a fixed sentence and a badge. */
export function bridgeStateOf(view: Pick<SignalBridgeView, "phase" | "reading">): { badge: { text: string; variant: "success" | "alert" | "muted" }; lines: string[] } {
  if (view.phase === "not_set_up") return { badge: { text: "Not set up", variant: "muted" }, lines: [SIGNAL_BRIDGE_STATE_TEXT.not_set_up] };
  if (view.phase === "no_secrets") return { badge: { text: "No secrets", variant: "muted" }, lines: [SIGNAL_BRIDGE_STATE_TEXT.no_secrets] };
  const r = view.reading;
  if (r === null) return { badge: { text: "Secrets created", variant: "muted" }, lines: [SIGNAL_BRIDGE_STATE_TEXT.unchecked] };
  if (!r.reachable) {
    const key = r.errorCode && r.errorCode in SIGNAL_BRIDGE_STATE_TEXT ? (r.errorCode as keyof typeof SIGNAL_BRIDGE_STATE_TEXT) : "unreachable";
    return { badge: { text: key === "secret_mismatch" ? "Secrets refused" : "Not reachable", variant: "alert" }, lines: [SIGNAL_BRIDGE_STATE_TEXT[key]] };
  }
  const lines: string[] = [];
  let bad = false;
  if (r.instanceOk === false) {
    bad = true;
    lines.push(SIGNAL_BRIDGE_STATE_TEXT.instance_refused);
  }
  if (r.programCheckOk === false) {
    bad = true;
    lines.push(SIGNAL_BRIDGE_STATE_TEXT.program_check_failed);
  }
  if (r.programState === "too_old") {
    bad = true;
    lines.push(SIGNAL_BRIDGE_STATE_TEXT.program_too_old);
  }
  else if (r.programState === "warn") lines.push(SIGNAL_BRIDGE_STATE_TEXT.program_warn);
  if (r.droppedTotal !== null && r.droppedTotal > 0) lines.push(SIGNAL_BRIDGE_STATE_TEXT.dropped);
  if (lines.length === 0) lines.push(SIGNAL_BRIDGE_STATE_TEXT.reachable);
  const warn = r.programState === "warn" || (r.droppedTotal ?? 0) > 0;
  return { badge: bad ? { text: r.instanceOk === false ? "Second copy refused" : r.programState === "too_old" ? "Too old" : "Check the bridge", variant: "alert" } : warn ? { text: "Update soon", variant: "alert" } : { text: "Reachable", variant: "success" }, lines };
}

function readingLine(r: Reading): string {
  const parts = [r.programVersion ? `Program ${r.programVersion}${r.programAgeDays !== null ? `, ${r.programAgeDays} days old` : ""}` : null, r.instanceOk === null ? null : r.instanceOk ? "One copy running" : "A second copy was refused", r.queuePending === null ? null : `Queue ${r.queuePending}`];
  return parts.filter((x): x is string => x !== null).join(" · ");
}

export function SignalBridgeRow({ laneId, view }: { laneId: string; view: SignalBridgeView }) {
  const router = useRouter();
  const variables = view.variables;
  const [shown, setShown] = useState<Shown | null>(null);
  const [reading, setReading] = useState<Reading | null>(view.reading);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [copied, setCopied] = useState<"to" | "from" | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false; // leaving the page drops the values with the component
    };
  }, []);
  const reauth = `/mfa?reauth=1&next=${encodeURIComponent(`/${laneId}/settings`)}`;
  const state = bridgeStateOf({ phase: view.phase, reading });
  const has = view.phase === "secrets_created";

  async function act(action: "create" | "replace" | "remove" | "check") {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/lanes/${encodeURIComponent(laneId)}/texts/bridge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }), cache: "no-store", credentials: "same-origin" });
      const body = (await res.json().catch(() => ({}))) as { state?: unknown; error?: unknown; to?: unknown; from?: unknown; reading?: Reading };
      if (!alive.current) return;
      if (!res.ok) {
        setMessage({ tone: "error", text: textOf(body.error) });
        return;
      }
      if ((body.state === "created" || body.state === "replaced") && typeof body.to === "string" && typeof body.from === "string") {
        setShown({ kind: body.state, to: body.to, from: body.from });
        setMessage({ tone: "ok", text: textOf(body.state) });
      } else if (body.state === "checked" && body.reading) {
        setReading(body.reading);
        setMessage({ tone: "ok", text: textOf("checked") });
        router.refresh();
      } else if (body.state === "removed") {
        setConfirmRemove(false);
        setShown(null);
        setReading(null);
        setMessage({ tone: "ok", text: textOf("removed") });
        router.refresh();
      } else setMessage({ tone: "error", text: textOf("unavailable") });
    } catch {
      if (alive.current) setMessage({ tone: "error", text: textOf("unavailable") });
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function copy(which: "to" | "from") {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(which === "to" ? shown.to : shown.from);
      setCopied(which);
    } catch {
      setCopied(null); // the value is selectable on screen
    }
  }
  function done() {
    setShown(null); // the values are forgotten here
    setCopied(null);
    router.refresh();
  }

  const buttons = (
    <div className="flex flex-col gap-3" data-testid="signal-bridge-actions">
      <div className="flex flex-wrap gap-2">
        {view.phase === "not_set_up" ? null : has ? (
          <>
            <Button variant="outline" disabled={busy} onClick={() => act("check")}>
              Check now
            </Button>
            {view.stepUpFresh ? (
              <>
                <Button variant="outline" disabled={busy} onClick={() => act("replace")}>
                  Replace secrets
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setConfirmRemove(true)}>
                  Remove
                </Button>
              </>
            ) : null}
          </>
        ) : view.stepUpFresh ? (
          <Button variant="default" disabled={busy} onClick={() => act("create")}>
            Create secrets
          </Button>
        ) : null}
      </div>
      {view.phase !== "not_set_up" && !view.stepUpFresh ? (
        <p className="text-small text-muted-foreground" data-testid="signal-bridge-step-up">
          To {has ? "replace or remove the secrets" : "create the secrets"}, first{" "}
          <a href={reauth} className="font-medium text-foreground underline underline-offset-4">
            confirm with your authenticator code
          </a>
          .
        </p>
      ) : null}
      {confirmRemove ? (
        <div role="dialog" aria-modal="false" aria-label="Remove the Signal bridge secrets?" data-testid="signal-bridge-remove-confirm" className="flex max-w-md flex-col gap-3 rounded-card border border-border bg-card p-4 text-small text-card-foreground">
          <p className="text-body font-medium text-foreground">Remove the secrets?</p>
          <p>Both pairs are deleted from the portal. The bridge can no longer talk to the portal until you create new secrets and paste them into its Variables page.</p>
          <div className="flex gap-2">
            <Button variant="default" disabled={busy} onClick={() => act("remove")}>
              Remove
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirmRemove(false)}>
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

  const rows = shown
    ? ([
        { which: "to" as const, name: variables.to, value: shown.to },
        { which: "from" as const, name: variables.from, value: shown.from },
      ])
    : [];
  const note = (
    <div className="flex flex-col gap-3">
      {state.lines.map((l) => (
        <p key={l} className="text-small text-muted-foreground" data-testid="signal-bridge-state">
          {l}
        </p>
      ))}
      {reading && view.phase === "secrets_created" ? (
        <p className="text-small text-muted-foreground" data-testid="signal-bridge-reading">
          {readingLine(reading)}
        </p>
      ) : null}
      {shown ? (
        <div role="region" aria-label="New Signal bridge secrets" data-testid="signal-bridge-secrets" className="flex flex-col gap-3 rounded-card border border-border bg-card p-4 text-card-foreground">
          <p className="text-body font-medium text-foreground">{shown.kind === "replaced" ? "New secrets" : "Your secrets"}: shown once</p>
          <p className="text-small">Paste each into the bridge service&apos;s Variables page. They are not shown again.</p>
          {rows.map((r) => (
            <div key={r.which} className="flex flex-col gap-1">
              <span className="text-small font-medium text-foreground" data-testid={`signal-secret-name-${r.which}`}>
                {r.name}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <code data-testid={`signal-secret-value-${r.which}`} className="min-w-0 flex-1 select-all break-all rounded bg-muted px-2 py-1 text-small">
                  {r.value}
                </code>
                <Button variant="outline" onClick={() => copy(r.which)} aria-label={`Copy ${r.name}`}>
                  {copied === r.which ? "Copied" : "Copy"}
                </Button>
              </div>
            </div>
          ))}
          <ul className="list-disc pl-5 text-small" data-testid="signal-secrets-reminders">
            <li>
              <code>{variables.lanes}</code> must list <code>{laneId}</code>.
            </li>
            <li>Paste each value into the hosting service&apos;s Variables page and nowhere else: not in a chat, an email or a file.</li>
            <li>Seal each variable there (its menu, Seal): a sealed value can no longer be read in the service&apos;s pages.</li>
            <li>Press &quot;Deploy&quot; there: a changed variable does nothing until then.</li>
            {shown.kind === "replaced" ? <li>The old pair keeps working for 30 more minutes, then it is forgotten.</li> : null}
          </ul>
          <div>
            <Button variant="default" onClick={done}>
              I have copied them
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <ConnectionRow
      testId="signal-bridge-card"
      provider="Signal bridge"
      sub="Reads Signal messages for this company"
      account={
        <span>
          Bridge {view.bridgeId}
          <span className="block text-small text-muted-foreground">{view.bridgeUrl}</span>
        </span>
      }
      status={<Badge variant={state.badge.variant}>{state.badge.text}</Badge>}
      lastSync={
        has ? (
          <span>
            Secrets created {view.createdAt ? when(view.createdAt) : ""}
            {view.previousValidUntil ? <span className="block text-small text-muted-foreground">Old pair accepted until {when(view.previousValidUntil)}</span> : null}
            {reading ? <span className="block text-small text-muted-foreground">Checked {when(reading.checkedAt)}</span> : null}
          </span>
        ) : (
          "No secrets yet"
        )
      }
      actions={view.unavailable ? <span className="text-small text-muted-foreground">Status unavailable</span> : buttons}
      note={note}
    />
  );
}
