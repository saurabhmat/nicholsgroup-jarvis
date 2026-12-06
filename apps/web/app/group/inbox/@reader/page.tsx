import { loadGroup } from "@/lib/group-page";

// T-373: the pane at /group/inbox (no mail open).
export default async function Page() {
  await loadGroup();
  return (
    <div data-testid="inbox-reader-empty" className="flex h-full min-h-48 items-center justify-center p-6 text-body text-muted-foreground">
      Select a mail to read it.
    </div>
  );
}
