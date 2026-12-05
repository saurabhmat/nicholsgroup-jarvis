// T-364: the Mail bar with the person's own mailboxes. Read by the LAYOUT (once; a layout is not drawn again by a row or filter click) with the same lane check the list uses (mailboxesFor: requireLane first; RLS and the
// comms view apply). The bar itself (the view control) is drawn at once as the fallback; a read that fails leaves the view control alone, never an error screen (the list reports its own problems).
import { unstable_rethrow } from "next/navigation";
import { guards } from "@/lib/guards";
import { mailboxesFor } from "@/lib/inbox";
import { InboxBar } from "./inbox-bar";

export async function InboxBarData({ params }: { params: Promise<{ laneId: string }> }) {
  const laneId = (await params).laneId;
  let mailboxes: { connectionId: string; account: string }[] | undefined;
  try {
    mailboxes = (await mailboxesFor(await guards(), laneId))?.map((m) => ({ connectionId: m.connectionId, account: m.account }));
  } catch (e) {
    unstable_rethrow(e);
  }
  return <InboxBar mailboxes={mailboxes} />;
}
