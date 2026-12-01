// Group Finance (T-314, spec 11.3): `/group/finance?period=`. The only value taken from the address is `period` (the reader validates it with the company Finance page's own parser). Never a lane, a
// connection or an account from the address. Access is re-checked here on every request.
import { loadGroup } from "@/lib/group-page";
import { readFinancePage } from "@/lib/group-home";
import { GroupFinanceBody } from "@/components/group-finance-page";
import { CardSkeleton } from "@/components/page-skeleton";
import { PageHeader } from "@nichols/ui";
import { Suspense } from "react";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const group = await loadGroup();
  // One read set per member company, started now (each never rejects); the columns wait for them inside their own boundary, behind the heading.
  const read = readFinancePage(group, await searchParams);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow={group.name} title="Finance" accent="at a glance" />
      <Suspense fallback={<CardSkeleton />}>
        <GroupFinanceBody read={read} now={new Date()} />
      </Suspense>
    </div>
  );
}
