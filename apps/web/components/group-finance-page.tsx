// Group Finance (T-314, docs/specs/group-view.md 11.3, 9.7): each member company's own Overview figures side by side, on `/group/finance?period=`. Server components. The page gives the already-started
// reads (`readFinancePage`: the four reads the company Finance page makes, once per member); this waits for all of them (whether anything is drawn depends on every answer), keeps the companies whose
// finance answered and draws, per company, the SAME four figure cards the company page draws (components/finance-page.tsx: Cash as "book balance", Accounts receivable, Bills due in 14 days, Net
// income), each with its own "as of" and source line, and links into that company's Receivables, Invoices & payments and Cash pages. The period toggle applies to every company.
// NO total, sum, average or count across companies (spec 9.7, D-79: this file does not import the sum module). A company that hides Finance, or whose role has no finance view, or that could not be
// asked at all, is absent and unnamed; when none is drawn the page says nothing that tells finance exists elsewhere. Figures are text from SQL; nothing is stored or logged.
import Link from "next/link";
import { EmptyState, GROUP_BASE, laneHref } from "@nichols/ui";
import { settled, type FinancePageRead } from "@/lib/group-home";
import { chipLabel, type Company } from "@/lib/group-merge";
import { connectionNote } from "@/lib/home-finance";
import { FINANCE_TABS } from "@/lib/finance-reports";
import { KPI_CARDS, PeriodLinksAt } from "./finance-page";

/** The caption of the group Finance table, word for word (it was the Home "Money by company" caption until T-345 removed that table): a person without the finance view in some company must not learn it has finance. */
export const FINANCE_CAPTION = "By company. Not a group total. Only companies whose finance you can see are listed.";

const LINK = "text-primary underline-offset-2 hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center";
/** Reports a company page has besides its Overview; each link opens THAT company's own page. */
const REPORT_TABS = FINANCE_TABS.filter((t) => t.key !== "overview");

export async function GroupFinanceBody({ read, now }: { read: FinancePageRead; now: Date }) {
  const all = await settled(read.results);
  // Deliberate (same as group Home's Money): a company whose read THREW draws nothing, not even an outage line, because a person who may not hold that company's finance view must not learn of an outage.
  // Only a company whose finance answered is drawn: hidden, refused, no finance view, or could not be asked at all is absent and unnamed.
  const shown = all.flatMap((r) => (r.state === "ok" ? [r] : []));
  if (shown.length === 0) return <EmptyState title="Nothing to show here" />;
  // Names are told apart by code only among the companies drawn (an absent company is never part of a label).
  const companies: Company[] = shown.map(({ laneId, laneName }) => ({ laneId, laneName }));
  return (
    <div data-testid="group-finance" className="flex flex-col gap-4">
      <PeriodLinksAt base={`${GROUP_BASE}/finance`} period={read.period} />
      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((r) => {
          const name = chipLabel(r, companies);
          const note = connectionNote(r.value.finance);
          return (
            <section key={r.laneId} aria-labelledby={`finance-${r.laneId}`} data-testid="group-finance-company" data-lane={r.laneId} className="flex min-w-0 flex-col gap-3">
              <h2 id={`finance-${r.laneId}`} className="font-heading text-card-title font-semibold text-foreground">
                <Link href={laneHref(r.laneId, "finance")} className={`${LINK} break-words`}>
                  {name}
                </Link>
              </h2>
              {note ? <p data-testid="finance-connection-note" className="text-small text-muted-foreground">{note}</p> : null}
              <div className="flex flex-col gap-4">
                {KPI_CARDS.map(({ key, Card }) => (
                  <Card key={key} laneId={r.laneId} laneName={r.laneName} period={read.period} data={r.value} now={now} level="h3" />
                ))}
              </div>
              <nav aria-label={`${name} finance reports`} className="flex flex-wrap gap-x-4 gap-y-1 text-small">
                {REPORT_TABS.map((t) => (
                  <Link key={t.key} href={laneHref(r.laneId, t.segment)} data-tab={t.key} className={LINK}>
                    {t.label}
                  </Link>
                ))}
              </nav>
            </section>
          );
        })}
      </div>
      <p data-testid="money-caption" className="text-small text-muted-foreground">
        {FINANCE_CAPTION}
      </p>
    </div>
  );
}
