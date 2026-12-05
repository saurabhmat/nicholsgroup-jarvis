"use client";
// T-360: an error on the group's Mail page ends in a quiet card, not the platform's error page. Self-contained on purpose (the group files' import and props rules, tests/group-structure.test.ts): it takes no props
// and imports nothing; "Try again" is a plain link to the same page (a full read, works without script). The error itself is never shown.
export default function GroupInboxError() {
  return (
    <div data-testid="mail-pane" className="flex flex-col gap-4">
      <div data-testid="mail-pane-error" role="status" className="flex flex-col items-start gap-3 rounded-card border border-border bg-card p-5 text-body text-muted-foreground sm:p-6">
        <p>This mail could not be opened just now.</p>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- on purpose: a full read after an error, and it works without script */}
        <a href="/group/inbox" data-testid="mail-pane-retry" className="rounded-control border border-border px-3 py-2 text-body font-medium text-foreground hover:bg-accent">
          Try again
        </a>
      </div>
    </div>
  );
}
