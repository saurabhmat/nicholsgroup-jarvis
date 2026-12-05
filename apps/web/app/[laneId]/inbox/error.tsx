"use client";
// T-360: an error on the list side of the Mail page ends in the same quiet card (no "Close": there is no open mail). The error itself is never shown.
import { MailPaneErrorScreen } from "@/components/mail-pane-error-screen";

export default function InboxError({ retry, reset }: { error: unknown; retry?: () => void; reset?: () => void }) {
  return <MailPaneErrorScreen withClose={false} {...(retry ? { retry } : {})} {...(reset ? { reset } : {})} />;
}
