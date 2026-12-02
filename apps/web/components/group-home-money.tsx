// Group Home: "Money by company" (T-310, docs/specs/group-view.md 9.7). Each company's OWN figures from its own SQL (`core.home_finance` for that lane, read by `readFinance`), side by side.
// One exception (T-317, spec 9.7.1, D-72): when two or more companies are drawn, ONE extra row "Sum of the companies shown", the exact sum of the figures above it (`sumShown`), or "Sum not shown: {reason}"
// per column. No other sum, average or count across companies. Cash is labelled "book balance"; every figure keeps its "As of" and its caveats; a company
// with Finance but no data shows its own state, not a zero. A company that hides Finance, or whose role has no finance view, is not drawn and nothing says it exists. When no company is
// drawn the whole section is not drawn. Waits for every company (whether the section exists depends on every answer); the reads start with the page, so only the slowest company counts.
// One DOM: a table from md; on a phone each row is a card with its three figures stacked.
import Link from "next/link";
import { laneHref } from "@nichols/ui";
import { settled, type FinanceRead, type LaneResult } from "@/lib/group-home";
import { financeCards, type FinanceCard } from "@/lib/home-finance";
import { chipLabel, type Company } from "@/lib/group-merge";
import { sumShown, type ColumnSum } from "@/lib/group-money-sum";

export const MONEY_CAPTION = "By company. Not a group total. Only companies whose finance you can see are listed.";
/** The caption when the sum row is drawn (two or more companies). */
export const MONEY_CAPTION_WITH_SUM = "By company, with the sum of the companies shown. Not a consolidation: amounts between the companies are not removed. Only companies whose finance you can see are listed and summed.";
export const SUM_TITLE = "Sum of the companies shown";

function SumCell({ sum, testId, label, book }: { sum: ColumnSum; testId: string; label: string; book?: boolean }) {
  return (
    <td data-label={label} data-testid={testId} className="align-top max-md:py-2 md:px-3 md:py-3">
      <div data-testid="money-lines" className="flex flex-col items-start gap-0.5">
        <span className="font-sans text-small font-medium text-muted-foreground md:hidden">{label}</span>
        {"notShown" in sum ? (
          <span className="text-small text-muted-foreground">{sum.notShown}</span>
        ) : (
          <>
            <span className="font-semibold tabular-nums text-foreground">{sum.value}</span>
            {book ? <span className="text-small text-muted-foreground">book balance</span> : null}
            {sum.qualifier ? <span className="text-small text-muted-foreground">{sum.qualifier}</span> : null}
            <span className="text-small text-muted-foreground">{sum.asOfLine}</span>
          </>
        )}
      </div>
    </td>
  );
}

function Cell({ card, laneId, isAdmin, label }: { card: FinanceCard | undefined; laneId: string; isAdmin: boolean; label: string }) {
  return (
    <td data-label={label} data-testid={`money-${card?.key ?? "none"}`} className="align-top max-md:py-2 md:px-3 md:py-3">
      {/* One line per part at every width: the figure, its qualifier, its "As of" and each caveat never run together (a table cell cannot be the flex column itself). */}
      <div data-testid="money-lines" className="flex flex-col items-start gap-0.5">
        <span className="font-sans text-small font-medium text-muted-foreground md:hidden">{label}</span>
        {card?.value !== undefined ? (
          <>
            <span className="font-semibold tabular-nums text-foreground">{card.value}</span>
            {card.qualifier ? <span className="text-small text-muted-foreground">{card.qualifier}</span> : null}
            {card.asOf ? <span className="text-small text-muted-foreground">{card.asOf}</span> : null}
            {card.flags.map((f) => (
              <span key={f} className="text-small text-muted-foreground">
                {f}
              </span>
            ))}
          </>
        ) : card?.statusText ? (
          card.connectLink && isAdmin ? (
            <Link href={laneHref(laneId, "settings")} className="text-small text-primary underline-offset-2 hover:underline">
              {card.statusText}
            </Link>
          ) : (
            <span className="text-small text-muted-foreground">{card.statusText}</span>
          )
        ) : null}
      </div>
    </td>
  );
}

export async function GroupMoney({ results, now }: { results: readonly Promise<LaneResult<FinanceRead>>[]; now: Date }) {
  const all = await settled(results);
  const companies: Company[] = all.map(({ laneId, laneName }) => ({ laneId, laneName }));
  // Only a company whose finance answered is drawn. A company that hides Finance, has no finance view for this person, or could not be asked at all is not drawn and not named: a role
  // without the finance view must not learn that finance exists (its outage is told only to a holder of the view, inside `readFinance`, as on company Home).
  const shown = all.flatMap((r) => (r.state === "ok" ? [r] : []));
  if (shown.length === 0) return null;
  // The sum covers exactly the companies drawn here (never one that is hidden, refused or unavailable), and only when there are two or more.
  const sum = shown.length >= 2 ? sumShown(shown.map((r) => ({ laneId: r.laneId, laneName: chipLabel(r, companies), finance: r.value.finance })), now) : null;
  return (
    <section aria-label="Money by company" data-testid="group-money" className="flex min-w-0 flex-col gap-4 rounded-card border border-border bg-card p-6 text-body text-card-foreground shadow-card">
      <h2 className="font-heading text-card-title font-semibold text-foreground">Money by company</h2>
      <table className="w-full border-collapse text-left max-md:block">
        <thead className="max-md:sr-only">
          <tr className="border-b border-border font-sans text-small font-medium text-muted-foreground">
            <th scope="col" className="py-2 pr-3 font-medium">Company</th>
            <th scope="col" className="px-3 py-2 font-medium">Cash (book balance)</th>
            <th scope="col" className="px-3 py-2 font-medium">AR more than 30 days past due</th>
            <th scope="col" className="px-3 py-2 font-medium">P&amp;L month to date</th>
          </tr>
        </thead>
        <tbody className="max-md:flex max-md:flex-col max-md:gap-3">
          {shown.map((r) => {
            const name = chipLabel(r, companies);
            const cards = financeCards(r.value.finance, now);
            const by = (k: FinanceCard["key"]) => cards.find((c) => c.key === k);
            return (
              <tr key={r.laneId} data-testid="money-row" data-lane={r.laneId} className="border-b border-border last:border-0 max-md:flex max-md:flex-col max-md:rounded-control max-md:border max-md:p-3">
                <th scope="row" className="py-3 pr-3 align-top font-medium max-md:py-1">
                  <Link href={laneHref(r.laneId, "finance")} className="text-primary underline-offset-2 hover:underline">
                    {name}
                  </Link>
                </th>
                <Cell card={by("cash")} laneId={r.laneId} isAdmin={r.value.isAdmin} label="Cash (book balance)" />
                <Cell card={by("ar30")} laneId={r.laneId} isAdmin={r.value.isAdmin} label="AR more than 30 days past due" />
                <Cell card={by("pnl")} laneId={r.laneId} isAdmin={r.value.isAdmin} label="P&L month to date" />
              </tr>
            );
          })}
          {sum ? (
            <tr data-testid="money-sum-row" className="border-b border-border bg-muted/40 font-medium last:border-0 max-md:flex max-md:flex-col max-md:rounded-control max-md:border max-md:p-3">
              <th scope="row" data-testid="money-sum-title" className="py-3 pr-3 align-top font-semibold text-foreground max-md:py-1">
                {SUM_TITLE}
              </th>
              <SumCell sum={sum.cash} testId="money-sum-cash" label="Cash (book balance)" book />
              <SumCell sum={sum.ar30} testId="money-sum-ar30" label="AR more than 30 days past due" />
              <SumCell sum={sum.pnl} testId="money-sum-pnl" label="P&L month to date" />
            </tr>
          ) : null}
        </tbody>
      </table>
      <p data-testid="money-caption" className="text-small text-muted-foreground">
        {sum ? MONEY_CAPTION_WITH_SUM : MONEY_CAPTION}
      </p>
    </section>
  );
}
