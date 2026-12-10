"use client";
// T-401: an error in the open mail's pane ends here, inside the pane; the list stays. Self-contained on purpose (the group files' import and props rules, tests/group-structure.test.ts): no props, no imports; "Try again" is a plain
// link to the group's list (a full read, works without script). The error itself is never shown.
export default function GroupReaderError() {
  return (
    <div data-testid="mail-pane" className="flex flex-col gap-4 p-4 sm:p-6">
      <div data-testid="mail-pane-error" role="status" className="flex flex-col items-start gap-3 rounded-card border border-border bg-card p-5 text-body text-muted-foreground sm:p-6">
        <p>This mail could not be opened just now.</p>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- on purpose: a full read after an error, and it works without script */}
        <a href="/group/messages" data-testid="mail-pane-retry" className="rounded-control border border-border px-3 py-2 text-body font-medium text-foreground hover:bg-accent">
          Try again
        </a>
      </div>
    </div>
  );
}
