// Group Home (T-307 header; T-308 onward the merged sections). Eyebrow: date and the group's name; greeting with the first name (read behind Suspense, so the header never waits
// on it); the 5-minute refresh. It never mounts BriefingAuto and calls no briefing action (spec P-5, G-7). Access is re-checked here on every request. The sections get each
// company's read as an already-started promise (lib/group-home.ts, one read per member through perLane) and each streams in its own boundary.
import { Suspense } from "react";
import { eyebrowDate } from "@/lib/format-date";
import { loadGroup } from "@/lib/group-page";
import { readApprovals, readBriefings, readCombined, readFinance } from "@/lib/group-home";
import { HOME_TZ } from "@/lib/home-tz";
import { GroupGreeting } from "@/components/group-greeting";
import { GroupApprovalLine } from "@/components/group-home-approvals";
import { GroupAttention } from "@/components/group-home-attention";
import { GroupAhead, GroupToday } from "@/components/group-home-calendar";
import { GroupMoney } from "@/components/group-home-money";
import { GroupCombinedSummary } from "@/components/group-home-combined-summary";
import { CardSkeleton } from "@/components/page-skeleton";
import { HomeAutoRefresh } from "@/components/home-auto-refresh";
import { homeHeading, PageHeader } from "@nichols/ui";

// T-323: the combined summary action runs from this page (its run goes into after(), up to 45 s); the same limit as company Home (T-249).
export const maxDuration = 300;

export default async function Page() {
  const group = await loadGroup();
  const now = new Date();
  // One read per member company, started together now (each never rejects); the sections below wait for what they need inside their own boundary.
  const briefs = readBriefings(group, now);
  const approvals = readApprovals(group);
  const money = readFinance(group);
  const combined = readCombined(group); // T-323: each company's own read of its stored combined paragraph; awaited only by the summary card
  const companies = group.members.map(({ laneId, name }) => ({ laneId, laneName: name }));
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        className="mb-2"
        eyebrow={`${eyebrowDate(now)} · ${group.name}`}
        title={
          <Suspense fallback={homeHeading(undefined, now).lead}>
            <GroupGreeting group={group} now={now} />
          </Suspense>
        }
        actions={<HomeAutoRefresh renderedAt={now.toISOString()} tz={HOME_TZ} />}
      />
      {/* Approvals waiting: one line per company that has any, each in its own boundary (a slow company never holds another); hidden when none. */}
      <div data-testid="group-approvals" className="flex flex-col gap-3 empty:hidden">
        {approvals.map((result, i) => (
          <Suspense key={group.members[i]?.laneId} fallback={null}>
            <GroupApprovalLine result={result} companies={companies} />
          </Suspense>
        ))}
      </div>
      {/* Phone order (one DOM, CSS order): approvals, the combined summary card, attention, Today, Next 7 days, money. Desktop: the combined card above attention in the left column
          (2 of 3 columns), Today and Next 7 days on the right, then Money by company. */}
      <div data-testid="group-home-grid" className="grid grid-cols-1 gap-5 md:grid-cols-3">
        <div data-testid="group-attention-slot" className="order-2 flex min-w-0 flex-col gap-5 md:order-none md:col-span-2">
          <Suspense fallback={<CardSkeleton />}>
            <GroupCombinedSummary results={briefs} now={now} combined={combined} />
          </Suspense>
          <Suspense fallback={<CardSkeleton />}>
            <GroupAttention results={briefs} now={now} />
          </Suspense>
        </div>
        <div data-testid="group-calendar-slot" className="order-3 flex min-w-0 flex-col gap-5 md:order-none">
          <Suspense fallback={<CardSkeleton />}>
            <GroupToday results={briefs} now={now} />
          </Suspense>
          <Suspense fallback={<CardSkeleton />}>
            <GroupAhead results={briefs} />
          </Suspense>
        </div>
        <div data-testid="group-money-slot" className="order-4 min-w-0 empty:hidden md:order-none md:col-span-3">
          <Suspense fallback={null}>
            <GroupMoney results={money} now={now} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
