"use client";
// T-364: Teams' account control: "All" and one entry per connected account, labelled by the account's domain mark (as the rows show it), the full address as the title and accessible name. Choosing one narrows the
// chat list at once in the browser (components/messages-scope.tsx holds the choice and writes it to the address); no page load. The shared joined control draws it (a menu above four accounts).
import { JoinedControl, type JoinedEntry } from "./joined-control";
import { useAccountFilter } from "./messages-scope";

export type BarAccount = { connectionId: string; label: string; account: string };

export function MessagesAccountControl({ accounts }: { accounts: readonly BarAccount[] }) {
  const filter = useAccountFilter();
  const chosen = filter?.account ?? null;
  const entries: JoinedEntry[] = [
    { key: "all", label: "All", active: chosen === null, onSelect: () => filter?.choose(null), testId: "messages-account-choice", data: { account: "all" } },
    ...accounts.map((a): JoinedEntry => ({ key: a.connectionId, label: a.label, active: chosen === a.connectionId, title: a.account, ariaLabel: `Account ${a.account}`, onSelect: () => filter?.choose(a.connectionId), testId: "messages-account-choice", data: { account: a.connectionId } })),
  ];
  return (
    <div className="flex min-w-0 max-w-full items-center gap-2" data-testid="messages-accounts">
      <span className="text-small text-muted-foreground">Account</span>
      <JoinedControl label="Account" entries={entries} menuAbove={5} />
    </div>
  );
}
