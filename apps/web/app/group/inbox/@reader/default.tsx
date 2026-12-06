import { loadGroup } from "@/lib/group-page";

// T-373: the pane where no @reader page matches (a hard load of any address under /group/inbox that is not a mail).
export default async function Default() {
  await loadGroup();
  return (
    <div data-testid="inbox-reader-empty" className="flex h-full min-h-48 items-center justify-center p-6 text-body text-muted-foreground">
      Select a mail to read it.
    </div>
  );
}
