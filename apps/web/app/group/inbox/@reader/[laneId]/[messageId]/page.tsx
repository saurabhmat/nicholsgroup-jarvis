// T-373 (D-115; Saurabh, Dec 5, 2026): the open mail in the GROUP Mail page's right pane, READ-ONLY. The ONE group file that takes `params` (tests/group-structure.test.ts names it). The lane in the address is only a NAME. In this order, before
// anything of a mail is read: (a) the group access check (`loadGroup`); (b) the code must equal, exactly, the code of one of the group's member companies for this person, else not found; from here on only the MEMBER's own code is used, never the
// address string; (c) the company's own module gate (comms) for that member; (d) the company pane's own READ part (components/mail-read.tsx), which makes the lane check, the session check and the proof of the mail itself. Nothing is passed in
// from here but that code and the id. No Reply, Reply all, Forward: they stay on the company's own page, which this pane links to. Nothing of the mail is stored, cached or logged here.
import Link from "next/link";
import { notFound } from "next/navigation";
import { laneHref } from "@nichols/ui";
import { loadGroup } from "@/lib/group-page";
import { groupMailHref, paneListQuery } from "@/lib/group-merge";
import { ModuleGate } from "@/components/module-gate";
import { MailRead } from "@/components/mail-read";
import { MailSettled } from "@/components/inbox-settled";

export const maxDuration = 60;

type Props = { params: Promise<{ laneId: string; messageId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default async function Page({ params, searchParams }: Props) {
  const group = await loadGroup(); // (a)
  const { laneId, messageId } = await params;
  const member = group.members.find((m) => m.laneId === laneId); // (b) the lookup: only the member's own code goes on
  if (!member) notFound();
  const search = (await searchParams) ?? {};
  const query = paneListQuery(search, group.members.map((m) => m.laneId));
  const code = member.laneId;
  return (
    <ModuleGate module="comms" params={Promise.resolve({ laneId: code })}>
      {/* (d) */}
      <MailRead
        params={Promise.resolve({ laneId: code, messageId })}
        searchParams={Promise.resolve(search)}
        hrefs={({ messageId: id }) => ({ listHref: `/group/inbox${query === "" ? "" : `?${query}`}`, selfHref: groupMailHref("/group/inbox", code, id, query) })}
        actions={({ msg }) => (
          <Link href={`${laneHref(code, "inbox")}/${encodeURIComponent(msg.meta.messageId)}`} data-testid="mail-open-in-company" className="order-2 inline-flex shrink-0 items-center rounded-control border border-border px-3 py-1.5 text-body font-medium text-foreground transition-colors hover:bg-accent">
            Open in {member.name}
          </Link>
        )}
      />
      {/* arrives with the pane: the placeholder drawn at the row click has done its work */}
      <MailSettled />
    </ModuleGate>
  );
}
