// T-364, T-365: the Mail bar's pure parts (no directive: the client bar and the tests share them).
export type BarMailbox = { connectionId: string; account: string };
export type ListView = "all" | "unread" | "important" | "waiting";
/** What the list on the screen is, or is about to be: the view and the chosen mailbox (null: all of them). */
export type ListState = { view: ListView; mailbox: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Query = { get(name: string): string | null };

const domainOf = (address: string): string => {
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at + 1).trim().toLowerCase() : "";
};

/** A mailbox's label: its DOMAIN when that is unique among the person's mailboxes, else the full address. The full address stays the title and the accessible name (the caller's). */
export function mailboxLabels(mailboxes: readonly BarMailbox[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const m of mailboxes) count.set(domainOf(m.account), (count.get(domainOf(m.account)) ?? 0) + 1);
  return new Map(mailboxes.map((m) => [m.connectionId, domainOf(m.account) !== "" && count.get(domainOf(m.account)) === 1 ? domainOf(m.account) : m.account]));
}

/** The list state an address names (the same rules as listQueryOf in lib/inbox-links.ts; a mailbox only by its shape here, the bar checks it against the person's own mailboxes). */
export function listStateOf(q: Query): ListState {
  if (q.get("view") === "waiting") return { view: "waiting", mailbox: null };
  const f = q.get("filter");
  const box = q.get("mailbox");
  return { view: f === "unread" || f === "important" ? f : "all", mailbox: box && UUID.test(box) ? box.toLowerCase() : null };
}

/** The address of a list state under `base` (the company's `/…/inbox`). */
export function listHref(base: string, s: ListState): string {
  if (s.view === "waiting") return `${base}?view=waiting`;
  const q = new URLSearchParams({ ...(s.view === "all" ? {} : { filter: s.view }), ...(s.mailbox ? { mailbox: s.mailbox } : {}) }).toString();
  return q === "" ? base : `${base}?${q}`;
}

/** The CSS that hides the rows on screen that cannot belong to the mailbox (`li[data-mailbox]` of another mailbox); only a well-shaped id is ever put in it. Hides only. */
export function mailboxPreviewCss(mailbox: string | null): string | null {
  return mailbox !== null && UUID.test(mailbox) ? `[data-testid="inbox-list-pane"] li[data-mailbox]:not([data-mailbox="${mailbox.toLowerCase()}"]){display:none}` : null;
}
