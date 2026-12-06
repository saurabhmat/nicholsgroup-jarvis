// One message, drawn in the Mail page's right pane (T-349; before: a page of its own). T-373: the READ part is components/mail-read.tsx (the group view uses it too); this file is that read part plus the company's Reply / Reply all / Forward slot,
// exactly as before: same output, same order, same limits. Everything the other files import from here is still exported from here.
import { Suspense } from "react";
import { ComposeSlot, composeModeOf } from "./compose-slot";
import { MailRead, type MailSearch } from "./mail-read";

export { MAIL_NOT_FOUND_TEXT, MessageBody, PROOF_LIMIT_MS } from "./mail-read";
export { COMPOSE_LIMIT_MS, ComposeSlot, composeModeOf } from "./compose-slot";

export async function MessagePage({ params, searchParams }: { params: Promise<{ laneId: string; messageId: string }>; searchParams?: Promise<MailSearch> }) {
  return MailRead({
    params,
    ...(searchParams ? { searchParams } : {}),
    actions: ({ laneId, msg, search }) => (
      <Suspense fallback={null}>
        <ComposeSlot laneId={laneId} msg={msg} initialMode={composeModeOf(search)} />
      </Suspense>
    ),
  });
}
