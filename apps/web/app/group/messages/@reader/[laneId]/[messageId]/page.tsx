// T-401: the open mail in the GROUP Messages page (a copy of app/group/inbox/@reader/[laneId]/[messageId]/page.tsx with the Messages addresses; the open mail of the group Mail page)'s right pane. T-374 (D-116, Dec 6): it also offers the company's own Reply, Reply all and Forward. The ONE group file that takes `params` (tests/group-structure.test.ts names it). The lane in the address is only a NAME. In this order, before
// anything of a mail is read: (a) the group access check (`loadGroup`); (b) the code must equal, exactly, the code of one of the group's member companies for this person, else not found; from here on only the MEMBER's own code is used, never the
// address string; (c) the company's own module gate (comms) for that member; (d) the company pane's own READ part (components/mail-read.tsx), which makes the lane check, the session check and the proof of the mail itself. Nothing is passed in
// from here but that code and the id. T-374: Reply, Reply all and Forward are the company's OWN `ComposeSlot` (offer, composer, the company's own routes, approvals module), given the member's code and the mail the read part PROVED; the
// pane adds no access and no kind of action. Its one extra input is `mailBase`, the address the step-up comes back to (`/group/inbox/<member code>`). The company page stays one quieter link. Nothing of the mail is stored, cached or logged here.
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { laneHref } from "@nichols/ui";
import { loadGroup } from "@/lib/group-page";
import { groupMailHref, paneListQuery } from "@/lib/group-merge";
import { ModuleGate } from "@/components/module-gate";
import { MailRead } from "@/components/mail-read";
import { MailSettled } from "@/components/inbox-settled";
import { ComposeSlot, composeModeOf } from "@/components/compose-slot";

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
        hrefs={({ messageId: id }) => ({ listHref: `/group/messages${query === "" ? "" : `?${query}`}`, selfHref: groupMailHref("/group/messages", code, id, query) })}
        actions={({ msg, search: sp }) => (
          <>
            <Suspense fallback={null}>
              <ComposeSlot laneId={code} msg={msg} initialMode={composeModeOf(sp)} mailBase={`/group/messages/${encodeURIComponent(code)}`} />
            </Suspense>
            <Link href={`${laneHref(code, "inbox")}/${encodeURIComponent(msg.meta.messageId)}`} data-testid="mail-open-in-company" className="order-3 inline-flex shrink-0 items-center text-small text-muted-foreground underline underline-offset-2 hover:text-foreground">
              Open in {member.name}
            </Link>
          </>
        )}
      />
      {/* arrives with the pane: the placeholder drawn at the row click has done its work */}
      <MailSettled />
    </ModuleGate>
  );
}
