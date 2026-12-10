"use client";
// The form of the card "This company's Microsoft apps" (T-403). The secret is typed into a password field, sent to the server action in one call and cleared at once; it is never kept after the call,
// never put in an address, a log or the page. The sentence shown after the call is chosen here from the action's fixed code, never taken from a reply. Without a fresh authenticator step-up the form is not
// offered: a link to the authenticator page (/mfa?reauth=1) comes back to Settings.
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Alert, AlertDescription, Button, Input, Label } from "@nichols/ui";
import { saveMicrosoftAppSecret } from "@/app/[laneId]/microsoft-app-actions";
import { MICROSOFT_APP_TEXT, type MicrosoftAppTextCode } from "@/lib/microsoft-app-text";

type Message = { tone: "ok" | "error"; text: string } | null;
const textOf = (code: unknown): string => (typeof code === "string" && code in MICROSOFT_APP_TEXT ? MICROSOFT_APP_TEXT[code as MicrosoftAppTextCode] : MICROSOFT_APP_TEXT.unavailable);

export function MicrosoftAppSecretForm({ laneId, kind, label, replace, stepUpFresh }: { laneId: string; kind: "microsoft" | "teams"; label: string; replace: boolean; stepUpFresh: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const field = useRef<HTMLInputElement>(null);
  const reauth = `/mfa?reauth=1&next=${encodeURIComponent(`/${laneId}/settings`)}`;
  const id = `own-app-secret-${kind}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const input = field.current;
    if (!input) return;
    const secret = input.value;
    input.value = ""; // cleared before the call: it is not kept in the page
    setBusy(true);
    setMessage(null);
    try {
      const r = await saveMicrosoftAppSecret(laneId, kind, secret);
      setMessage({ tone: r.ok ? "ok" : "error", text: textOf(r.code) });
      if (r.ok) {
        setOpen(false);
        router.refresh();
      }
    } catch {
      setMessage({ tone: "error", text: MICROSOFT_APP_TEXT.unavailable });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid={`own-app-actions-${kind}`}>
      <div>
        <Button variant={replace ? "outline" : "default"} disabled={busy} onClick={() => setOpen(!open)}>
          {replace ? "Replace secret" : "Enter secret"}
        </Button>
      </div>
      {open && !stepUpFresh ? (
        <p className="text-small text-muted-foreground" data-testid={`own-app-step-up-${kind}`}>
          To {replace ? "replace" : "enter"} the secret, first{" "}
          <a href={reauth} className="font-medium text-foreground underline underline-offset-4">
            confirm with your authenticator code
          </a>
          .
        </p>
      ) : null}
      {open && stepUpFresh ? (
        <form onSubmit={submit} className="flex max-w-md flex-col gap-2" data-testid={`own-app-form-${kind}`} autoComplete="off">
          <Label htmlFor={id}>Client secret of the {label.toLowerCase()}</Label>
          <Input ref={field} id={id} name={id} type="password" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} required minLength={1} maxLength={256} pattern="\S+" disabled={busy} />
          <p className="text-small text-muted-foreground">Paste the secret&apos;s Value (not its ID). It is stored encrypted and never shown again.</p>
          <div>
            <Button type="submit" disabled={busy}>
              {replace ? "Replace" : "Store"}
            </Button>
          </div>
        </form>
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
