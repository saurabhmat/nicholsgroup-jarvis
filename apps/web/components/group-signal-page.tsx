// Group Messages (T-396, docs/specs/signal.md 9.2): the person's OWN Signal conversations of every member company with Signal switched on and shown in the group, merged by last message time, each row with its
// company's name. A click opens the conversation in the company's own page (`/<CODE>/texts?conv=<id>`), where the answer will be written (D-126 item 3): no composer here. A company without Signal is silent; one whose
// bridge cannot be reached shows one line; without any Signal anywhere the page keeps its placeholder. Server component. The reads are started by the page (`readSignal`); the company of a row is the result's, never
// the row's. Titles and previews are untrusted text (rule 9): React text only, never a link made from them.
import Link from "next/link";
import { Badge, EmptyState, laneHref, navItem } from "@nichols/ui";
import { settled, type LaneResult, type SignalRead } from "@/lib/group-home";
import { chipLabel, type Company } from "@/lib/group-merge";
import { initialsOf } from "@/lib/chat-memory";
import { LaneNotice } from "./group-lane-notice";

// The group page's own fixed sentences (a group file imports no other lib file; tests pin these to the company page's words).
export const GROUP_SIGNAL_TEXT = {
  unknownContact: "Unknown contact",
  unknownGroup: "Unknown group",
  unread: "Unread",
  unavailable: "Signal could not be reached. Reload in a minute.",
  bridge: "The Signal bridge cannot be reached for this company.",
  open: "Open its Messages",
  none: "No Signal conversations yet.",
} as const;
const LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";

export async function GroupSignal({ results }: { results: readonly Promise<LaneResult<SignalRead>>[] }) {
  const all = await settled(results);
  const companies: Company[] = all.map(({ laneId, laneName }) => ({ laneId, laneName }));
  const shown = all.filter((r) => r.state === "ok" || r.state === "unavailable");
  if (shown.length === 0) {
    const item = navItem("texts");
    return <EmptyState title={item.placeholder.title} description={item.placeholder.description} />; // the group placeholder, kept
  }
  const rows = all
    .flatMap((r) => (r.state === "ok" ? r.value.rows.map((row) => ({ company: { laneId: r.laneId, laneName: r.laneName }, row })) : []))
    .sort((a, b) => (b.row.at ?? "").localeCompare(a.row.at ?? ""));
  return (
    <div data-testid="group-signal" className="flex min-w-0 flex-col gap-3">
      <div data-testid="group-signal-notices" className="flex flex-col gap-1">
        {all.map((r) =>
          r.state === "unavailable" ? (
            <LaneNotice key={r.laneId} company={chipLabel(r, companies)} testId="group-lane-notice">
              {GROUP_SIGNAL_TEXT.unavailable}{" "}
              <Link href={laneHref(r.laneId, "texts")} className={LINK}>
                {GROUP_SIGNAL_TEXT.open}
              </Link>
            </LaneNotice>
          ) : r.state === "ok" && r.value.unreachable ? (
            <LaneNotice key={r.laneId} company={chipLabel(r, companies)} testId="group-lane-notice">
              {GROUP_SIGNAL_TEXT.bridge}
            </LaneNotice>
          ) : null,
        )}
      </div>
      {rows.length > 0 ? (
        <ul data-testid="group-signal-list" className="divide-y divide-border overflow-hidden rounded-card border border-border bg-card">
          {rows.map(({ company, row }) => {
            const title = row.title !== "" ? row.title : row.group ? GROUP_SIGNAL_TEXT.unknownGroup : GROUP_SIGNAL_TEXT.unknownContact;
            return (
              <li key={`${company.laneId}:${row.id}`}>
                <Link href={`${laneHref(company.laneId, "texts")}?conv=${row.id}`} prefetch={false} data-testid="group-signal-row" data-lane={company.laneId} className="flex min-h-14 items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/70 focus-visible:bg-muted">
                  <span aria-hidden className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-small font-semibold text-muted-foreground">
                    {initialsOf(title)}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span dir="auto" className={`min-w-0 truncate text-body ${row.unread ? "font-semibold" : "font-medium"}`}>
                        {title}
                      </span>
                      <span className="shrink-0 text-small text-muted-foreground">{row.time}</span>
                    </span>
                    <span dir="auto" className="min-w-0 truncate text-small text-muted-foreground">
                      {row.preview}
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" data-testid="signal-company-chip" className="max-w-full whitespace-normal text-left">
                        {chipLabel(company, companies)}
                      </Badge>
                      {row.unread ? <span role="img" aria-label={GROUP_SIGNAL_TEXT.unread} data-testid="group-signal-unread" className="size-2.5 shrink-0 rounded-full bg-primary" /> : null}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState title={GROUP_SIGNAL_TEXT.none} />
      )}
    </div>
  );
}
