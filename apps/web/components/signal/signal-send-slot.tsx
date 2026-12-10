// What sits below an open Signal conversation in place of nothing (T-398; docs/specs/signal.md 10.5): the composer when every gate is open, ONE fixed line when one gate is off (not switched on, text not kept, the bridge,
// unlinked from the phone, the authenticator code), and nothing at all for someone who does not own the connection. The gates were decided on the server (lib/signal-send-gates.ts) and are checked again by the route
// and the database when Send is pressed. The "Unlock sending" link is the existing authenticator step (`/mfa?reauth=1`) and comes back to this very conversation.
import Link from "next/link";
import { laneHref } from "@nichols/ui";
import type { SignalSendView } from "@/lib/signal-send-gates";
import { SIGNAL_OFF_TEXT } from "@/lib/signal-send-text";
import { SignalComposer } from "./signal-composer";

const settingsHref = (laneId: string): string => `${laneHref(laneId, "settings")}#connections`;

export function SignalSendSlot({ laneId, conversationId, view, returnTo }: { laneId: string; conversationId: string; view: SignalSendView | undefined; /** T-401: where the authenticator step comes back to (the group Messages page with this conversation open); default: the company's own page. */ returnTo?: string }) {
  if (view === undefined || view.kind === "none") return null;
  if (view.kind === "ready") return <SignalComposer laneId={laneId} conversationId={conversationId} {...(returnTo ? { returnTo } : {})} />;
  const link = "inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4 lg:min-h-8";
  return (
    <div data-testid="signal-send-off" data-reason={view.reason} className="border-t border-border bg-card px-4 py-3 text-body text-muted-foreground max-lg:sticky max-lg:bottom-0">
      {view.reason === "step_up" ? (
        <Link href={`/mfa?reauth=1&next=${encodeURIComponent(returnTo ?? `${laneHref(laneId, "texts")}?conv=${conversationId}`)}`} prefetch={false} data-testid="signal-unlock" className={link}>
          {SIGNAL_OFF_TEXT.step_up}
        </Link>
      ) : (
        <>
          {SIGNAL_OFF_TEXT[view.reason]}
          {view.reason === "unlinked" ? (
            <>
              {" "}
              <Link href={settingsHref(laneId)} className={link}>
                {SIGNAL_OFF_TEXT.relink}
              </Link>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
