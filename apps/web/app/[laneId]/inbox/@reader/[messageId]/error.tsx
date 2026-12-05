"use client";
// T-360: an error in the open mail's pane ends here, inside the pane; the list stays. The error itself is never shown.
import { MailPaneErrorScreen } from "@/components/mail-pane-error-screen";

export default function ReaderError({ retry, reset }: { error: unknown; retry?: () => void; reset?: () => void }) {
  return <MailPaneErrorScreen {...(retry ? { retry } : {})} {...(reset ? { reset } : {})} />;
}
