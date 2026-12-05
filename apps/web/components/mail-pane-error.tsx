// T-360: the quiet card a mail pane ends in when the mail could not be opened (a step failed or took too long). One look for the server page (a plain "Try again" link) and the error screens (a button).
// It never shows an error message, a digest, a subject, an address or text of a mail.
import type { ReactNode } from "react";

export const MAIL_UNAVAILABLE_TEXT = "This mail could not be opened just now.";
export const TRY_AGAIN_CLASS = "rounded-control border border-border px-3 py-2 text-body font-medium text-foreground hover:bg-accent";

export function MailPaneError({ top, action }: { top: ReactNode; action: ReactNode }) {
  return (
    <div data-testid="mail-pane" className="flex flex-col gap-4">
      {top}
      <div data-testid="mail-pane-error" role="status" className="flex flex-col items-start gap-3 rounded-card border border-border bg-card p-5 text-body text-muted-foreground sm:p-6">
        <p>{MAIL_UNAVAILABLE_TEXT}</p>
        {action}
      </div>
    </div>
  );
}
