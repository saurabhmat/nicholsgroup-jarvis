"use client";
// The buttons of the Monday row (T-378; spec 6.4). The token is typed into a password field, sent to the server action in one call and cleared at once; it is never kept after the call, never put in an
// address, a log or the page. The sentence shown after an action is chosen here from the action's fixed code, never taken from a reply. Without a fresh authenticator step-up the form is not offered:
// a link to the authenticator page (/mfa?reauth=1) comes back to Settings.
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Alert, AlertDescription, Button, Input, Label } from "@nichols/ui";
import { checkMondayNow, connectMondayToken, disconnectMondayToken } from "@/app/[laneId]/monday-actions";
import { MONDAY_ACTION_TEXT, type MondayActionCode } from "@/lib/monday-action-text";

type Message = { tone: "ok" | "error"; text: string } | null;
const textOf = (code: unknown): string => (typeof code === "string" && code in MONDAY_ACTION_TEXT ? MONDAY_ACTION_TEXT[code as MondayActionCode] : MONDAY_ACTION_TEXT.unavailable);

export function MondayConnectionActions({ laneId, connectionId, stepUpFresh }: { laneId: string; connectionId: string | null; stepUpFresh: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState<"closed" | "connect" | "replace">("closed");
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const field = useRef<HTMLInputElement>(null);
  const reauth = `/mfa?reauth=1&next=${encodeURIComponent(`/${laneId}/settings`)}`;

  async function run(work: () => Promise<{ ok: boolean; code: string }>, closes: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const r = await work();
      setMessage({ tone: r.ok ? "ok" : "error", text: textOf(r.code) });
      if (r.ok) {
        if (closes) setForm("closed");
        setConfirmOff(false);
        router.refresh();
      }
    } catch {
      setMessage({ tone: "error", text: MONDAY_ACTION_TEXT.unavailable });
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const input = field.current;
    if (!input) return;
    const token = input.value;
    input.value = ""; // cleared before the call: it is not kept in the page
    await run(() => connectMondayToken(laneId, token, form === "replace"), true);
  }

  const open = form !== "closed";
  return (
    <div className="flex flex-col gap-3" data-testid="monday-actions">
      <div className="flex flex-wrap gap-2">
        {connectionId === null ? (
          <Button variant="default" disabled={busy} onClick={() => setForm(open ? "closed" : "connect")}>
            Connect Monday
          </Button>
        ) : (
          <>
            <Button variant="outline" disabled={busy} onClick={() => run(() => checkMondayNow(laneId), false)}>
              Check now
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setForm(open ? "closed" : "replace")}>
              Replace token
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirmOff(true)}>
              Disconnect
            </Button>
          </>
        )}
      </div>
      {open && !stepUpFresh ? (
        <p className="text-small text-muted-foreground" data-testid="monday-step-up">
          To {form === "replace" ? "replace" : "enter"} the token, first{" "}
          <a href={reauth} className="font-medium text-foreground underline underline-offset-4">
            confirm with your authenticator code
          </a>
          .
        </p>
      ) : null}
      {open && stepUpFresh ? (
        <form onSubmit={submit} className="flex max-w-md flex-col gap-2" data-testid="monday-token-form" autoComplete="off">
          <Label htmlFor="monday-token">Monday API token</Label>
          <Input ref={field} id="monday-token" name="monday-token" type="password" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} required minLength={20} maxLength={4096} disabled={busy} />
          <p className="text-small text-muted-foreground">The token is checked with Monday, stored encrypted and never shown again.</p>
          <div>
            <Button type="submit" disabled={busy}>
              {form === "replace" ? "Replace token" : "Connect"}
            </Button>
          </div>
        </form>
      ) : null}
      {confirmOff && connectionId !== null ? (
        <div role="dialog" aria-modal="false" aria-label="Disconnect Monday?" data-testid="monday-disconnect-confirm" className="flex max-w-md flex-col gap-3 rounded-card border border-border bg-card p-4 text-small text-card-foreground">
          <p className="text-body font-medium text-foreground">Disconnect Monday?</p>
          <p>The stored token is deleted from the portal and Tasks stops showing boards. Nothing is sent to Monday: to end the token itself, regenerate it in Monday (Developers, My access tokens).</p>
          <div className="flex gap-2">
            <Button variant="default" disabled={busy} onClick={() => run(() => disconnectMondayToken(laneId, connectionId), false)}>
              Disconnect
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirmOff(false)}>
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
}
