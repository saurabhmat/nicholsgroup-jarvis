"use client";
// The only client parts of the Signal Messages page (T-396; docs/specs/signal.md 9.1). Neither draws anything and neither holds message text: `SignalLive` asks the portal's OWN route (never the bridge) whether the
// person's conversations changed, every 15 seconds while the tab is visible (not while it is hidden; at once when it becomes visible), and has the server draw the page again when they did; `SignalReadMarker` records
// the portal's own read marker of the open conversation through the portal's own route (nothing is changed in Signal). Both stop at a refusal and never show an error: the page stays as it was.
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { SIGNAL_POLL_MS } from "@/lib/signal-texts-text";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function SignalLive({ laneId, conversationId, stamp }: { laneId: string; conversationId: string | null; stamp: string }) {
  const router = useRouter();
  useEffect(() => {
    let stopped = false;
    let busy = false;
    const url = `/api/lanes/${encodeURIComponent(laneId)}/texts/updates?since=${encodeURIComponent(stamp)}${conversationId !== null && UUID.test(conversationId) ? `&conv=${conversationId}` : ""}`;
    async function check(): Promise<void> {
      if (stopped || busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          stopped = true; // signed out, or no longer allowed: stop asking
          return;
        }
        if (!res.ok) return; // busy or down: try again at the next tick
        const answer: unknown = await res.json();
        if (typeof answer === "object" && answer !== null && (answer as { changed?: unknown }).changed === true) router.refresh();
      } catch {
        // a network failure is not an error to show: the next tick asks again
      } finally {
        busy = false;
      }
    }
    const timer = setInterval(() => void check(), SIGNAL_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [laneId, conversationId, stamp, router]);
  return null;
}

/** Posts the read marker once when a conversation with unread messages is open (the time of its newest message; the database refuses a time far ahead and never moves a marker back). */
export function SignalReadMarker({ laneId, conversationId, readThrough }: { laneId: string; conversationId: string; readThrough: string }) {
  useEffect(() => {
    if (!UUID.test(conversationId)) return;
    const ctl = new AbortController();
    void fetch(`/api/lanes/${encodeURIComponent(laneId)}/texts/read`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversation: conversationId, readThrough }),
      signal: ctl.signal,
    }).catch(() => undefined);
    return () => ctl.abort();
  }, [laneId, conversationId, readThrough]);
  return null;
}
