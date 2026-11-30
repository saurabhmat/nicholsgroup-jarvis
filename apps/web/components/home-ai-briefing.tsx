// AI briefing on Home (T-231c; T-234 part 2: merged into "Needs your attention"; T-235 part 2: the "Today at a glance" panel): the summary (first 3 lines of the briefing, the rest
// behind "More"), the Top 3 priorities, "Summary at <time>" plus the owner's controls (T-235: Updating summary…, the ⋯ menu; no Run button), the deadlines list (folded), and the
// why/next notes shown on the attention items. All model text is plain text (React escapes it); sources and links come from the
// stored refs (metadata), never from the model.
import Link from "next/link";
import { Badge } from "@nichols/ui";
import { inboxHref } from "@/lib/inbox-links";
import { formatDateTimeIn, maskFigures, senderLabel, type AttentionNote, type BriefRef } from "@nichols/briefing/domain";
import type { FailureCode } from "@nichols/briefing/domain";
import type { SavedBriefingView } from "@/lib/briefing";
import { FailureReason } from "./briefing-failure";
import type { ReactNode } from "react";
import { newsTime } from "@/lib/news-time";
import { PersistedDetails } from "./home-scope";
import { fieldText, sentencesText } from "@/lib/home-text";

const STATUS: Record<SavedBriefingView["status"], { label: string; variant: "success" | "outline" | "alert" }> = {
  ready: { label: "Ready", variant: "success" },
  partial: { label: "Partial: see Settings → Connections", variant: "outline" },
  failed: { label: "Could not be prepared", variant: "alert" },
};

/** "EST" / "PST" for the zone at that moment; the zone name when the runtime has no short name. */
function zoneAbbr(tz: string, iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(iso)).find((p) => p.type === "timeZoneName")?.value ?? tz;
  } catch {
    return tz;
  }
}

/** The summary is the first three lines of the briefing (2-3 sentences); the rest sits behind "More from the briefing". */
const SUMMARY_LINES = 3;
/** Without an AI briefing the rule-based sentences stand in for the summary: at most two. */
const FALLBACK_LINES = 2;
const TOP_PRIORITIES = 3;

/**
 * "Today at a glance" (T-235 part 2), the top of "Needs your attention": a cream panel with a 3px gold edge holding the AI summary
 * (2-3 sentences), then "Top priorities" as a numbered list of three (bold action, muted reason), then "Summary at <time>" with the
 * owner's `controls` (T-235 part 1: Updating summary..., the menu; no Run button). Without an AI briefing (none yet, failed, or not
 * configured) the rule-based sentences stand in and exactly ONE muted line says "AI summary unavailable: <reason>"; the admin
 * hint continues that same line, only when the server passed one (admins only).
 * `failure`: why the newest attempt (or the AI setup) failed, a fixed code; `failureHint`: the admin hint, set server-side only for owner or admin_technical.
 */
export function AiBriefing({ brief, fallbackLines, tz, controls = null, now = new Date(), failure = null, failureHint = null, staleLine = null, headingId = "glance-title" }: { laneId?: string; /** The heading's id (T-310: the group Home draws several cards, so each needs its own); the default is company Home's. */ headingId?: string; brief: SavedBriefingView | null; fallbackLines: string[]; tz: string; controls?: ReactNode; now?: Date; failure?: FailureCode | null; failureHint?: string | null; /** T-238 F: the one deterministic line when mail or calendar data (or the summary) is older than 24 hours; null when fresh. */ staleLine?: string | null }) {
  // T-237: a line or sentence holding a masked-figure placeholder is dropped, never shown; raw ISO times become the viewer's time.
  const shownLines = brief && brief.status !== "failed" ? brief.content.lines.flatMap((l) => sentencesText(l, tz) ?? []) : [];
  const lines = shownLines.length > 0 ? shownLines : null;
  const shownFallback = fallbackLines.flatMap((l) => sentencesText(l, tz) ?? []);
  const priorities = (brief && brief.status !== "failed" ? brief.content.priorities : [])
    .flatMap((p) => {
      const text = fieldText(p.text, tz);
      return text ? [{ text, reason: fieldText(p.reason, tz) }] : [];
    })
    .slice(0, TOP_PRIORITIES);
  return (
    <section data-testid="ai-briefing" aria-labelledby={headingId} className="mb-1 flex flex-col gap-3 rounded-control rounded-l-none border-l-[3px] border-l-gold bg-background px-4 py-3">
      <h3 id={headingId} className="font-sans text-small font-semibold text-foreground">
        Today at a glance
      </h3>
      {staleLine ? (
        <p data-testid="stale-data-line" className="text-small font-medium text-foreground">
          {staleLine}
        </p>
      ) : null}
      {lines ? (
        <div className="max-w-4xl">
          <p data-testid="briefing" className="text-body text-foreground">
            {lines.slice(0, SUMMARY_LINES).join(" ")}
          </p>
          {lines.length > SUMMARY_LINES ? (
            <PersistedDetails id="briefing-more" testId="briefing-more" className="mt-1 text-small" summaryClassName="cursor-pointer text-primary" summary="More from the briefing">
              <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-body text-foreground">
                {lines.slice(SUMMARY_LINES).map((l, i) => (
                  <li key={String(i)}>{l}</li>
                ))}
              </ul>
            </PersistedDetails>
          ) : null}
        </div>
      ) : shownFallback.length > 0 ? (
        <p data-testid="briefing" className="max-w-4xl text-body text-foreground">
          {shownFallback.slice(0, FALLBACK_LINES).join(" ")}
        </p>
      ) : (
        <p className="text-body text-muted-foreground">Your briefing appears here once this company&apos;s sources are connected.</p>
      )}
      {/* One muted line, never a stack: why there is no (new) AI summary. The admin hint continues the same line. */}
      {!lines && (failure || (brief && (brief.status === "failed" || brief.lastFailedAt))) ? (
        <p>
          <FailureReason code={failure} hint={failureHint} />
        </p>
      ) : lines && failure ? (
        <p>
          <FailureReason code={failure} hint={failureHint} prefix="Newest attempt not prepared" />
        </p>
      ) : brief && brief.status !== "failed" && brief.lastFailedAt ? (
        <p data-testid="briefing-last-failed" className="text-small text-muted-foreground">
          A newer attempt at {formatDateTimeIn(brief.lastFailedAt, tz)} could not be prepared; this is the last good briefing.
        </p>
      ) : null}
      {priorities.length > 0 ? (
        <div data-testid="priorities-row" className="flex flex-col gap-2">
          <h4 className="font-sans text-small font-semibold text-foreground">{priorities.length === 1 ? "Top priority" : "Top priorities"}</h4>
          <ol data-testid="priorities" className="flex list-decimal flex-col gap-2 pl-5 text-body marker:text-muted-foreground">
            {priorities.map((p, i) => (
              <li key={String(i)} className="min-w-0 break-words">
                <span className="font-semibold text-foreground">{p.text}</span>
                {p.reason ? <span className="text-muted-foreground">{` \u2013 ${p.reason}`}</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {brief ? (
          <span data-testid="briefing-prepared" className="text-small text-muted-foreground" title={[brief.status === "failed" ? null : `Mail reviewed ${formatDateTimeIn(brief.windowFrom, tz)} – ${formatDateTimeIn(brief.windowTo, tz)}`, `Times in ${zoneAbbr(tz, brief.preparedAt)}`].filter(Boolean).join(" · ")}>
            {brief.status === "failed" ? "Last attempt" : "Summary at"} {brief.status === "failed" ? formatDateTimeIn(brief.preparedAt, tz) : newsTime(brief.preparedAt, tz, now)}
          </span>
        ) : (
          <span className="text-small text-muted-foreground">From your connected sources</span>
        )}
        {brief && brief.status === "partial" ? <Badge variant={STATUS.partial.variant}>{STATUS.partial.label}</Badge> : null}
        {controls}
      </div>
    </section>
  );
}

/** "Open thread" goes to the thread in Jarvis (the stored provider link is not used: it left Jarvis for a Google page). */
const refLink = (laneId: string, r: BriefRef | undefined) =>
  r ? (
    <Link href={inboxHref(laneId, r.messageId)} className="text-small text-primary underline-offset-2 hover:underline">
      Open thread
    </Link>
  ) : null;

/** Deadlines and follow-ups from today's briefing (folded under "Drafts and deadlines" on Home). */
export function Deadlines({ laneId, brief, tz }: { laneId: string; brief: SavedBriefingView | null; tz: string }) {
  if (!brief || brief.status === "failed") return null;
  const byRef = new Map(brief.refs.map((r) => [r.ref, r]));
  const { deadlines } = brief.content;
  return (
    <section aria-label="Deadlines and follow-ups" className="flex flex-col gap-2">
      <h3 className="text-body font-semibold text-foreground">Deadlines and follow-ups</h3>
      {deadlines.length === 0 ? (
        <p className="text-body text-muted-foreground">No deadlines or follow-ups in what was read.</p>
      ) : (
        <ul data-testid="deadlines" className="flex flex-col divide-y divide-border">
          {deadlines.map((d, i) => {
            const r = d.ref ? byRef.get(d.ref) : undefined;
            const text = fieldText(d.text, tz);
            if (!text) return null; // a deadline whose text holds a masked-figure placeholder is dropped (T-237)
            const due = fieldText(d.due, tz);
            const subject = r?.subject ? fieldText(maskFigures(r.subject), tz) : null;
            return (
              <li key={String(i)} className="flex flex-col gap-1 py-2 text-body">
                <span className="text-foreground">
                  {text}
                  {due ? <span className="text-muted-foreground"> · due {due}</span> : null}
                </span>
                {r ? (
                  <span className="flex flex-wrap items-baseline gap-2 text-small text-muted-foreground">
                    {[r.mailbox, r.fromName || r.fromAddress ? senderLabel(r.fromName ?? null, r.fromAddress ?? null) : null, subject, r.receivedAt ? formatDateTimeIn(r.receivedAt, tz) : null].filter(Boolean).join(" · ")}
                    {refLink(laneId, r)}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Provider message -> the email.send proposal the briefing prepared (T-231d), for the Reply action. */
export function repliesByMessage(brief: SavedBriefingView | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!brief || brief.status === "failed") return out;
  const byRef = new Map(brief.refs.map((r) => [r.ref, r]));
  for (const d of brief.content.replies) {
    const r = byRef.get(d.ref);
    if (r && d.proposalId) out.set(`${r.connectionId}:${r.messageId}`, d.proposalId);
  }
  return out;
}

/** The AI note for one attention thread (matched by provider message id), shown under the rule-based item. */
export function notesByMessage(brief: SavedBriefingView | null): Map<string, AttentionNote> {
  const out = new Map<string, AttentionNote>();
  if (!brief || brief.status === "failed") return out;
  const byRef = new Map(brief.refs.map((r) => [r.ref, r]));
  for (const a of brief.content.attention) {
    const r = byRef.get(a.ref);
    if (r) out.set(`${r.connectionId}:${r.messageId}`, a);
  }
  return out;
}
