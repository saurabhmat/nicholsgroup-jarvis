"use client";
// T-401: an error on the group's Messages page ends in a quiet card, not the platform's error page. Self-contained (the group files' import and props rules): no props, no imports; "Try again" is a plain link (a full read).
export default function GroupMessagesError() {
  return (
    <div data-testid="group-messages-error" role="status" className="flex flex-col items-start gap-3 rounded-card border border-border bg-card p-5 text-body text-muted-foreground sm:p-6">
      <p>Messages could not be loaded just now.</p>
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- on purpose: a full read after an error, and it works without script */}
      <a href="/group/messages" className="rounded-control border border-border px-3 py-2 text-body font-medium text-foreground hover:bg-accent">
        Try again
      </a>
    </div>
  );
}
