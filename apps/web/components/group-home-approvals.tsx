// Group Home: approvals waiting, one line per company that has any (T-309, docs/specs/group-view.md 9.3). Server component, one per company so each company's line streams on its own and
// a slow or failed company never holds or hides another. A count only: no recipient, subject or text. No approve, edit or reject here (a link into the company's own Approvals page, where the
// approval path runs). Nothing is added across companies. A failure or a zero draws nothing, exactly as company Home does.
import Link from "next/link";
import { buttonVariants, laneHref } from "@nichols/ui";
import type { LaneResult } from "@/lib/group-home";
import { chipLabel, type Company } from "@/lib/group-merge";

export async function GroupApprovalLine({ result, companies }: { result: Promise<LaneResult<number>>; companies: readonly Company[] }) {
  const r = await result;
  if (r.state !== "ok" || r.value <= 0) return null;
  const name = chipLabel(r, companies);
  return (
    <section aria-label={`Approvals waiting in ${name}`} data-testid="group-approvals-line" data-lane={r.laneId} className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-gold bg-card px-5 py-3 text-card-foreground shadow-card">
      <p className="text-body font-medium text-foreground">
        {name}: {r.value === 1 ? "1 approval waiting" : `${String(r.value)} approvals waiting`}
      </p>
      <Link href={laneHref(r.laneId, "approvals")} aria-label={`Review approvals in ${name}`} className={buttonVariants({ variant: "outline" })}>
        Review
      </Link>
    </section>
  );
}
