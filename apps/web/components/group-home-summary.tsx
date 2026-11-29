// Group Home: each company's own saved summary, read-only (T-310, docs/specs/group-view.md 9.6). One server component per company, so each card streams on its own and a slow or failed
// company never holds or hides another. It shows what the company's own `latestBriefing` returned (read once, with the attention list, by `readBriefings`) through the existing AiBriefing
// card with NO controls: no Regenerate, no BriefingAuto, no briefing action, no model call (spec P-5, G-7). It never starts a run, even a per-company one. No text of two companies is ever
// put in one string: each card is one company's. "No summary yet" links to the company's own Home, where the existing automatic run may start under that company's rules.
import Link from "next/link";
import { laneHref } from "@nichols/ui";
import { staleDataLine } from "@nichols/briefing/domain";
import { HOME_TZ, type BriefingRead, type LaneResult } from "@/lib/group-home";
import { chipLabel, type Company } from "@/lib/group-merge";
import { AiBriefing } from "./home-ai-briefing";
import { GroupSummaryFold } from "./group-summary-fold";

export async function GroupSummary({ result, companies, now }: { result: Promise<LaneResult<BriefingRead>>; companies: readonly Company[]; now: Date }) {
  const r = await result;
  const name = chipLabel(r, companies);
  if (r.state === "unavailable") {
    return (
      <GroupSummaryFold title={`${name} summary`} testId="group-summary-unavailable">
        <p className="text-small text-muted-foreground">
          <span className="font-medium text-foreground">{name}</span>: could not be loaded. Reload in a minute.
        </p>
      </GroupSummaryFold>
    );
  }
  // A company that hides Mail, is refused, or whose role gives no mail view contributes nothing and no line.
  if (r.state !== "ok") return null;
  const { saved, brief, mailShown } = r.value;
  if (!mailShown) return null;
  if (!saved) {
    return (
      <GroupSummaryFold title={`${name} summary`} testId="group-summary-none">
        <p className="text-body text-muted-foreground">No summary yet for {name}.</p>
        <Link href={laneHref(r.laneId)} className="self-start py-1 text-small font-medium text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center">
          Open {name} Home <span aria-hidden>{"→"}</span>
        </Link>
      </GroupSummaryFold>
    );
  }
  const preparedAt = saved.status === "failed" ? null : saved.preparedAt;
  return (
    <GroupSummaryFold title={`${name} summary`} testId="group-summary">
      <AiBriefing laneId={r.laneId} headingId={`glance-title-${r.laneId}`} brief={saved} fallbackLines={[]} tz={HOME_TZ} now={now} staleLine={staleDataLine(brief.coverage, now, preparedAt)} />
    </GroupSummaryFold>
  );
}
