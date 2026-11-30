// Group Home: ONE combined summary card, "Today at a glance" (T-319, docs/specs/group-summary.md 5.4). Server component. It receives each company's ALREADY-STARTED read (`readBriefings`),
// waits for all of them, and draws what the pure `mergeSummaries` made of the companies' saved summaries. No model, no run, no control, no briefing action, no server action (spec P-5, G-7).
// The summary text was written by a model from mail: it is untrusted, drawn as text only (React escapes it); no link is made from it. Every sentence and priority is one company's, drawn with that
// company's name or chip (`data-lane`); the only links are each company's own Home. A company the person cannot see the mail view of is absent and unnamed.
// T-323 (Part B, docs/specs/group-summary.md 6.8): when the page also hands over `combined` (each company's own read of its stored paragraph), the card shows the model-written paragraph ABOVE Part A. The
// paragraph is plain text, one element per sentence, under the label "Written by AI from each company's summary at {time}; check each company below"; Part A is drawn under it unchanged, always. The card
// stays a server component: it asks `combinedSummaryState()` (a read: no claim, no model call) only when two or more companies qualify; the menu (Regenerate) and the auto component are the only client parts.
// Part A never waits for Part B: the card awaits only the companies' saved summaries, and Part B (its reads, the state read, the paragraph, the label, the status line, the hint, the menu and the auto
// component) is in its OWN <Suspense> boundaries with an empty fallback, above Part A in the DOM so it still reads first. A Part B that fails or is slow leaves Part A as it is.
// Without `combined` (or with fewer than two qualifying companies, or a person who is not owner in every one) the output is exactly Part A, with no line about Part B.
import Link from "next/link";
import { Suspense } from "react";
import { laneHref } from "@nichols/ui";
import { settled, type BriefingRead, type CombinedLaneRead, type LaneResult } from "@/lib/group-home";
import { combinedSummaryState } from "@/app/group/combined-summary-actions";
import { CombinedSummaryAuto } from "@/components/combined-summary-auto";
import { CombinedSummaryMenu } from "@/components/combined-summary-menu";
import { HOME_TZ } from "@/lib/home-tz";
import { chipLabel, joinNames, mergeSummaries, paragraphTime, pickCombined, summaryLanesOf, type Company } from "@/lib/group-merge";

const HOME_LINK = "self-start py-1 text-small font-medium text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";

const subtitle = (across: readonly Company[], label: (c: Company) => string): string | null => {
  if (across.length === 0) return null;
  if (across.length === 1) return `From ${label(across[0] as Company)}`;
  if (across.length === 2) return `Across ${label(across[0] as Company)} and ${label(across[1] as Company)}`;
  return `Across ${String(across.length)} companies`;
};

/** What Part B puts on the card (null: nothing, so the card is Part A only). */
type PartBView = NonNullable<Awaited<ReturnType<typeof partBOf>>>;
/** Never rejects: a Part B that cannot be worked out is "nothing" (Part A is unaffected). */
const partB = (combined: readonly Promise<LaneResult<CombinedLaneRead>>[], all: readonly Company[], now: Date): Promise<PartBView | null> => partBOf(combined, all, now).catch(() => null);

async function partBOf(combined: readonly Promise<LaneResult<CombinedLaneRead>>[], all: readonly Company[], now: Date) {
  const results = await settled(combined);
  const qualifying = results.filter((r) => r.state === "ok" && r.value.qualifies).length;
  // Fewer than two companies qualify (policy, role, no summary, a failed summary, a hidden Mail module): nothing, and nothing asked. A company whose read failed makes the set unknown: no line either.
  if (qualifying < 2 || results.some((r) => r.state === "unavailable")) return null;
  const st = await combinedSummaryState();
  if (!st.eligible) return null;
  const pick = pickCombined(results);
  const label = (c: Company) => chipLabel(c, all);
  const shown = pick.state === "show" ? { names: joinNames(pick.companies.map(label)), lines: pick.lines, at: paragraphTime(pick.summaryAt, HOME_TZ, now) } : null;
  return {
    shown,
    hint: !st.configured && shown === null ? st.hint : null,
    failed: shown === null && st.configured && pick.state === "failed",
    // A run starts on this load only for a set with no matching paragraph, the AI set up and no failed set to retry by itself (a failed run is retried by Regenerate, never in a loop).
    auto: st.configured && (pick.state === "none" || pick.state === "stale"),
    running: st.running,
    menu: st.configured,
    later: st.gate !== null,
  };
}

/** The "⋯" menu, drawn in the card's header row once Part B is known (an empty fallback until then). */
async function PartBMenu({ b }: { b: Promise<PartBView | null> }) {
  const v = await b;
  return v?.menu ? <CombinedSummaryMenu gate={v.later} /> : null;
}

/** The model-written paragraph and its lines, above Part A. */
async function PartBBody({ b }: { b: Promise<PartBView | null> }) {
  const v = await b;
  if (!v) return null;
  return (
    <>
      {v.shown ? (
        <div data-testid="group-combined-paragraph" className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-4">
          <h3 className="font-sans text-small font-semibold text-foreground">Across {v.shown.names}</h3>
          {v.shown.lines.map((line, i) => (
            <p key={i} data-testid="group-combined-sentence" className="max-w-4xl text-body text-foreground">
              {line}
            </p>
          ))}
          <p data-testid="group-combined-label" className="text-small text-muted-foreground">
            Written by AI from each company&apos;s summary at {v.shown.at}; check each company below
          </p>
        </div>
      ) : null}
      {v.hint ? (
        <p data-testid="group-combined-hint" className="text-small text-muted-foreground">
          {v.hint}
        </p>
      ) : null}
      {v.failed ? (
        <p data-testid="group-combined-failed" className="text-small text-muted-foreground">
          The combined summary could not be prepared.
        </p>
      ) : null}
      {v.auto ? <CombinedSummaryAuto running={v.running} /> : null}
    </>
  );
}

export async function GroupCombinedSummary({ results, now, combined }: { results: readonly Promise<LaneResult<BriefingRead>>[]; now: Date; combined?: readonly Promise<LaneResult<CombinedLaneRead>>[] }) {
  const lanes = summaryLanesOf(await settled(results));
  if (lanes.length === 0) return null;
  const companies: Company[] = lanes.map(({ laneId, laneName }) => ({ laneId, laneName }));
  // Started now, awaited only inside the Part B boundaries below: Part A is drawn without waiting for it.
  const b = combined ? partB(combined, companies, now) : null;
  const label = (c: Company) => chipLabel(c, companies);
  const merged = mergeSummaries(lanes, now, HOME_TZ);
  const sub = subtitle(merged.across, label);
  const header = (
    <div className="flex flex-col gap-1">
      <h2 id="group-glance-title" className="font-heading text-card-title font-semibold text-foreground">
        Today at a glance
      </h2>
      {sub ? (
        <p data-testid="group-summary-across" className="text-small text-muted-foreground">
          {sub}
        </p>
      ) : null}
    </div>
  );
  return (
    <section data-testid="group-combined-summary" aria-labelledby="group-glance-title" className="flex min-w-0 flex-col gap-4 rounded-card border border-border bg-card p-6 text-body text-card-foreground shadow-card">
      {b ? (
        <div className="flex items-start justify-between gap-2">
          {header}
          <Suspense fallback={null}>
            <PartBMenu b={b} />
          </Suspense>
        </div>
      ) : (
        header
      )}
      {b ? (
        <Suspense fallback={null}>
          <PartBBody b={b} />
        </Suspense>
      ) : null}
      {merged.priorities.length > 0 ? (
        <div data-testid="group-priorities" className="flex flex-col gap-2">
          <h3 className="font-sans text-small font-semibold text-foreground">{merged.priorities.length === 1 ? "Top priority" : "Top priorities"}</h3>
          <ol className="flex list-decimal flex-col gap-2 pl-5 marker:text-muted-foreground">
            {merged.priorities.map((p) => (
              <li key={p.key} data-testid={p.key} data-lane={p.companies[0]?.laneId} className="min-w-0 break-words">
                <span className="font-semibold text-foreground">{p.text}</span>
                {p.reason ? <span className="text-muted-foreground">{` – ${p.reason}`}</span> : null}{" "}
                {p.companies.map((c) => (
                  <span key={c.laneId} data-testid="company-chip" className="mr-1 inline-block rounded-full border border-border px-2 py-0.5 text-small text-muted-foreground">
                    {label(c)}
                  </span>
                ))}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {merged.parts.map(({ company, lines, more, status }) => (
        <div key={company.laneId} data-testid="group-summary-part" data-lane={company.laneId} className="flex flex-col gap-2">
          <h3 className="font-sans text-small font-semibold text-foreground">{label(company)}</h3>
          {lines.map((l) => (
            <p key={l.key} data-testid={l.key} data-lane={company.laneId} className="max-w-4xl text-body text-foreground">
              {l.text}
            </p>
          ))}
          {more.length > 0 ? (
            <details data-testid="group-summary-more" className="text-small">
              <summary className="cursor-pointer text-primary max-md:flex max-md:min-h-11 max-md:items-center">More from {label(company)}</summary>
              <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-body text-foreground">
                {more.map((l) => (
                  <li key={l.key} data-testid={l.key} data-lane={company.laneId}>
                    {l.text}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <p data-testid="group-summary-status" className="flex flex-wrap items-center gap-x-3 text-small text-muted-foreground">
            {status.summaryAt ? <span>{status.summaryAt}</span> : null}
            {status.partial ? <span className="rounded-full border border-border px-2 py-0.5">Partial</span> : null}
          </p>
          {status.failedLine ? <p className="text-small text-muted-foreground">{status.failedLine}</p> : null}
          {status.staleLine ? (
            <p data-testid="stale-data-line" className="text-small font-medium text-foreground">
              {status.staleLine}
            </p>
          ) : null}
          <Link href={laneHref(company.laneId)} className={HOME_LINK}>
            Full summary on {label(company)} Home <span aria-hidden>{"→"}</span>
          </Link>
        </div>
      ))}
      {merged.without.map(({ company, kind }) => (
        <div key={company.laneId} data-testid={`group-summary-${kind}`} data-lane={company.laneId} className="flex flex-col gap-1">
          {kind === "unreadable" ? (
            <p className="text-small text-muted-foreground">
              <span className="font-medium text-foreground">{label(company)}</span>: could not be loaded. Reload in a minute.
            </p>
          ) : (
            <>
              <p className="text-body text-muted-foreground">{kind === "none" ? `No summary yet for ${label(company)}.` : `${label(company)}: the summary could not be prepared.`}</p>
              <Link href={laneHref(company.laneId)} className={HOME_LINK}>
                Open {label(company)} Home <span aria-hidden>{"→"}</span>
              </Link>
            </>
          )}
        </div>
      ))}
    </section>
  );
}
