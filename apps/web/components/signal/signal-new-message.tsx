"use client";
// "New message" (T-398; docs/specs/signal.md 10.1, 10.5): a searchable list of the person's own contacts and groups, read live from the bridge by the portal's own route (names only, as untrusted React text; no number
// and no account id is ever drawn, and no link is made from a name). Choosing one asks the portal's own route to find or create that conversation (BEFORE any message exists, so nothing is sent here), and the page
// opens it at `?conv=<id>` with the same composer. Shown only when sending is on. The list is read once when the panel opens and filtered in the browser.
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@nichols/ui";
import { SIGNAL_NEW_TEXT } from "@/lib/signal-send-text";

type Peer = { kind: "contact" | "group"; ref: string; name: string };
type Load = { kind: "idle" } | { kind: "loading" } | { kind: "failed" } | { kind: "ready"; items: Peer[]; capped: boolean };
const SHOWN = 100;

const isPeer = (v: unknown): v is Peer => typeof v === "object" && v !== null && ((v as Peer).kind === "contact" || (v as Peer).kind === "group") && typeof (v as Peer).ref === "string" && typeof (v as Peer).name === "string";

export function SignalNewMessage({ laneId, connectionId }: { laneId: string; connectionId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ kind: "idle" });
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (!open || load.kind !== "idle") return;
    const ctl = new AbortController();
    setLoad({ kind: "loading" }); // eslint-disable-line react-hooks/set-state-in-effect -- starts the one read when the panel opens
    void (async () => {
      try {
        const res = await fetch(`/api/lanes/${encodeURIComponent(laneId)}/texts/contacts?connection=${encodeURIComponent(connectionId)}`, { credentials: "same-origin", cache: "no-store", signal: ctl.signal });
        const body: unknown = await res.json().catch(() => null);
        const items = typeof body === "object" && body !== null ? (body as { items?: unknown }).items : null;
        if (!res.ok || !Array.isArray(items)) {
          setLoad({ kind: "failed" });
          return;
        }
        setLoad({ kind: "ready", items: items.filter(isPeer), capped: (body as { capped?: unknown }).capped === true });
      } catch {
        if (!ctl.signal.aborted) setLoad({ kind: "failed" });
      }
    })();
    return () => ctl.abort();
  }, [open, load.kind, laneId, connectionId]);

  const shown = useMemo(() => {
    if (load.kind !== "ready") return [];
    const q = query.trim().toLowerCase();
    return load.items.filter((p) => q === "" || p.name.toLowerCase().includes(q)).slice(0, SHOWN);
  }, [load, query]);

  async function choose(p: Peer) {
    if (busy.current) return; // a double click is one request
    busy.current = true;
    setStarting(true);
    setError(null);
    try {
      const res = await fetch(`/api/lanes/${encodeURIComponent(laneId)}/texts/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ connection: connectionId, kind: p.kind, ref: p.ref }),
      });
      const body: unknown = await res.json().catch(() => null);
      const id = typeof body === "object" && body !== null ? (body as { conversationId?: unknown }).conversationId : null;
      if (!res.ok || typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) {
        setError(SIGNAL_NEW_TEXT.startFailed);
        return;
      }
      setOpen(false);
      setQuery("");
      router.push(`/${laneId}/texts?conv=${id}`);
    } catch {
      setError(SIGNAL_NEW_TEXT.startFailed);
    } finally {
      busy.current = false;
      setStarting(false);
    }
  }

  return (
    <div data-testid="signal-new" className="flex min-w-0 flex-col gap-2">
      <Button type="button" variant="outline" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="signal-new-button" className="min-h-11 self-start lg:min-h-9">
        {SIGNAL_NEW_TEXT.button}
      </Button>
      {open ? (
        <div role="group" aria-label={SIGNAL_NEW_TEXT.title} data-testid="signal-new-panel" className="flex min-w-0 flex-col gap-2 rounded-card border border-border bg-card p-3">
          <label htmlFor="signal-new-search" className="sr-only">
            {SIGNAL_NEW_TEXT.searchLabel}
          </label>
          <input
            id="signal-new-search"
            type="search"
            data-testid="signal-new-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={SIGNAL_NEW_TEXT.search}
            autoComplete="off"
            className="min-h-11 w-full rounded-card border border-input bg-background px-3 text-body lg:min-h-9"
          />
          {load.kind === "loading" || load.kind === "idle" ? <p className="text-small text-muted-foreground">{SIGNAL_NEW_TEXT.loading}</p> : null}
          {load.kind === "failed" ? (
            <p role="alert" data-testid="signal-new-failed" className="text-small">
              {SIGNAL_NEW_TEXT.failed}
            </p>
          ) : null}
          {load.kind === "ready" && load.items.length === 0 ? <p className="text-small text-muted-foreground">{SIGNAL_NEW_TEXT.none}</p> : null}
          {load.kind === "ready" && load.items.length > 0 && shown.length === 0 ? <p className="text-small text-muted-foreground">{SIGNAL_NEW_TEXT.empty}</p> : null}
          {shown.length > 0 ? (
            <ul data-testid="signal-new-list" className="flex max-h-72 flex-col overflow-y-auto overscroll-contain">
              {shown.map((p) => (
                <li key={`${p.kind}:${p.ref}`}>
                  <button
                    type="button"
                    disabled={starting}
                    onClick={() => void choose(p)}
                    data-testid="signal-new-item"
                    data-kind={p.kind}
                    className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-card px-2 text-left hover:bg-muted focus-visible:bg-muted disabled:opacity-60 lg:min-h-9"
                  >
                    <span dir="auto" className="min-w-0 flex-1 truncate text-body">
                      {p.name !== "" ? p.name : p.kind === "group" ? SIGNAL_NEW_TEXT.unknownGroup : SIGNAL_NEW_TEXT.unknownContact}
                    </span>
                    <span className="shrink-0 text-small text-muted-foreground">{p.kind === "group" ? SIGNAL_NEW_TEXT.group : SIGNAL_NEW_TEXT.contact}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {load.kind === "ready" && load.capped ? <p className="text-small text-muted-foreground">{SIGNAL_NEW_TEXT.capped}</p> : null}
          {starting ? <p className="text-small text-muted-foreground">{SIGNAL_NEW_TEXT.starting}</p> : null}
          {error !== null ? (
            <p role="alert" data-testid="signal-new-error" className="text-small">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
