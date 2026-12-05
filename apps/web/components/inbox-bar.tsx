"use client";
// T-364, T-365: Mail's ONE filter bar, under the page title and above both panes: the view control (All, Unread, Important, Still waiting) and, with two or more mailboxes, the account control (All and one entry
// per mailbox, labelled by its domain when that is unique, else by its address; the full address is the entry's title and accessible name). Both are the shared joined control (components/joined-control.tsx).
// The company comes from the address; the mailboxes are the person's own (read by the layout under the same guards as the list); the active entries come from the address (useSearchParams) until a press says otherwise
// for the frames before the server's list arrives (T-365: the pressed entry is marked in the same frame, and a thin line shows that the list is on its way). Every address is the one the strips always had.
import { usePathname } from "next/navigation";
import { laneHref } from "@nichols/ui";
import { listHref, mailboxLabels, type BarMailbox, type ListState, type ListView } from "@/lib/inbox-bar";
import { JoinedControl, type JoinedEntry } from "./joined-control";
import { useInboxScope } from "./inbox-open-context";

const VIEWS: readonly { view: ListView; label: string }[] = [
  { view: "all", label: "All" },
  { view: "unread", label: "Unread" },
  { view: "important", label: "Important" },
  { view: "waiting", label: "Still waiting" },
];
/** "All" and up to four mailboxes are a strip; more are a menu. */
const ACCOUNT_STRIP_MAX = 5;

export function InboxBar({ mailboxes }: { mailboxes?: readonly BarMailbox[] }) {
  const lane = usePathname().split("/")[1] ?? "";
  const scope = useInboxScope();
  const base = laneHref(lane, "inbox");
  const ids = new Set((mailboxes ?? []).map((m) => m.connectionId));
  const fromAddress: ListState = scope ? { ...scope.current, mailbox: scope.current.mailbox && ids.has(scope.current.mailbox) ? scope.current.mailbox : null } : { view: "all", mailbox: null };
  const shown = scope?.pending ?? fromAddress;
  const press = (s: ListState) => () => scope?.press(s);
  const views: JoinedEntry[] = VIEWS.map((v) => {
    const target: ListState = v.view === "waiting" ? { view: "waiting", mailbox: null } : { view: v.view, mailbox: fromAddress.mailbox };
    return { key: v.view, label: v.label, active: shown.view === v.view, href: listHref(base, target), onSelect: shown.view === v.view ? undefined : press(target) };
  });
  const labels = mailboxLabels(mailboxes ?? []);
  const accounts: JoinedEntry[] | null =
    mailboxes && mailboxes.length >= 2 && shown.view !== "waiting"
      ? [
          { key: "all", label: "All", active: shown.mailbox === null, href: listHref(base, { view: fromAddress.view, mailbox: null }), testId: "inbox-mailbox-chip", onSelect: shown.mailbox === null ? undefined : press({ view: fromAddress.view, mailbox: null }) },
          ...mailboxes.map((m): JoinedEntry => {
            const target: ListState = { view: fromAddress.view, mailbox: m.connectionId };
            return { key: m.connectionId, label: labels.get(m.connectionId) ?? m.account, active: shown.mailbox === m.connectionId, href: listHref(base, target), title: m.account, ariaLabel: `Mailbox ${m.account}`, testId: "inbox-mailbox-chip", onSelect: shown.mailbox === m.connectionId ? undefined : press(target) };
          }),
        ]
      : null;
  return (
    <div data-testid="inbox-bar" className="relative flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      <JoinedControl label="Filter mail" entries={views} />
      {accounts ? (
        <div className="flex min-w-0 max-w-full items-center gap-2">
          <span className="hidden text-small text-muted-foreground sm:inline">Account</span>
          <JoinedControl label="Mailbox" entries={accounts} menuAbove={ACCOUNT_STRIP_MAX} testId="inbox-mailbox-chips" />
        </div>
      ) : null}
      {scope?.pending ? <div aria-hidden data-testid="inbox-progress" className="absolute inset-x-0 -bottom-1 h-0.5 overflow-hidden rounded-full bg-muted"><div className="h-full w-1/3 bg-primary motion-safe:animate-pulse" /></div> : null}
    </div>
  );
}
