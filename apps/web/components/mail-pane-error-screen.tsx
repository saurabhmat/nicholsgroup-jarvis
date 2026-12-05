"use client";
// T-360: the error screen of the Mail route (the pane's slot and the list side). Shown INSIDE the page, so the list and the header stay. Nothing of the error is drawn (no message, no digest): Next already logged it on the server.
// "Try again" is `retry` (reads the pane once more; Next 16 docs), with `reset` as the older name.
import { useParams } from "next/navigation";
import { laneHref } from "@nichols/ui";
import { MailPaneError, TRY_AGAIN_CLASS } from "./mail-pane-error";
import { MailPaneTop } from "./mail-pane-top";

export function MailPaneErrorScreen({ retry, reset, withClose = true }: { retry?: () => void; reset?: () => void; withClose?: boolean }) {
  const params = useParams<{ laneId?: string | string[] }>();
  const lane = typeof params.laneId === "string" ? params.laneId : null;
  const listHref = lane === null ? "/" : laneHref(encodeURIComponent(lane), "inbox");
  const again = retry ?? reset;
  return (
    <MailPaneError
      top={withClose && lane !== null ? <MailPaneTop laneId={lane} listHref={listHref} /> : null}
      action={
        <button type="button" data-testid="mail-pane-retry" onClick={() => again?.()} className={TRY_AGAIN_CLASS}>
          Try again
        </button>
      }
    />
  );
}
