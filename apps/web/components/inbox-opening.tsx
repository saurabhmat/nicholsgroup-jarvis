"use client";
// T-365: what the reader pane shows from the click on a row until the server's pane has arrived: the mail's header from the ROW's own data (subject, sender, date, mailbox mark) and a placeholder of the text's
// final shape. Drawn OVER the pane (the reader pane is `relative`), so the server's pane is mounted underneath and takes over without a jump. Everything is the row's metadata, drawn as text (rule 9); no body here.
import { cn } from "@nichols/ui";
import type { OpenMail } from "./inbox-open-context";

function Bar({ className }: { className?: string }) {
  return <div aria-hidden className={cn("rounded-control bg-muted motion-safe:animate-pulse", className)} />;
}

export function InboxOpening({ mail }: { mail: OpenMail }) {
  return (
    <section aria-label="Mail" aria-busy="true" data-testid="mail-opening" className="absolute inset-0 z-10 flex min-w-0 flex-col gap-4 overflow-hidden bg-card p-5 sm:p-6">
      <header className="flex min-w-0 flex-col gap-1">
        <h2 dir="auto" data-testid="mail-opening-subject" className="break-words text-h3 font-semibold">
          {mail.subject ?? "(no subject)"}
        </h2>
        <p dir="auto" className="flex min-w-0 flex-wrap items-center gap-x-3 text-body text-muted-foreground">
          <span data-testid="mail-opening-sender" className="min-w-0 truncate">
            {mail.sender}
          </span>
          <span data-testid="mail-opening-when" className="shrink-0 tabular-nums">
            {mail.when}
          </span>
          {mail.source ? (
            <span data-testid="mail-opening-source" className="min-w-0 truncate text-small">
              {mail.source}
            </span>
          ) : null}
        </p>
        <span role="status" className="sr-only">
          Loading mail
        </span>
      </header>
      <div aria-hidden data-testid="mail-opening-skeleton" className="flex flex-col gap-3 border-t border-border pt-4">
        <Bar className="h-4 w-11/12" />
        <Bar className="h-4 w-4/5" />
        <Bar className="h-4 w-full" />
        <Bar className="h-4 w-2/3" />
      </div>
    </section>
  );
}
