"use client";
// T-365: drawn by the server's mail pane once it has arrived: the placeholder drawn at the click (components/inbox-opening.tsx) has done its work.
import { useEffect } from "react";
import { useInboxScope } from "./inbox-open-context";

export function MailSettled() {
  const settle = useInboxScope()?.settle;
  useEffect(() => {
    settle?.();
  }, [settle]);
  return null;
}
