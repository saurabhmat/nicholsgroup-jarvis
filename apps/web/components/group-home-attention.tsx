// Group Home: "Needs your attention" across the companies (T-308, docs/specs/group-view.md 9.4, 9.8). Server component. It receives each company's ALREADY-STARTED read (one promise per
// member, from `readBriefings` in lib/group-home.ts; none rejects), waits for all of them (a merged list needs every answer, and one company failing never hides another), merges them
// with the pure `mergeAttention`, and draws rows that each carry their own company. It reads nothing itself, writes nothing and starts no AI run. Every link goes into `/{laneId}/...`
// of the row's own company. Nothing is added across companies: the counts shown are each company's own. Mail text (subjects, senders) is untrusted and drawn as text only.
import Link from "next/link";
import { EmptyState, laneHref, PageSection } from "@nichols/ui";
import { settled, type BriefingRead, type LaneResult } from "@/lib/group-home";
import { HOME_TZ } from "@/lib/home-tz";
import { mailFailed, needsMailReconnect, noMailbox } from "@/lib/group-sections";
import { chipLabel, mergeAttention, type AttentionLane, type Company } from "@/lib/group-merge";
import { freshWindowText } from "@/lib/fresh-window";
import { AttentionRow } from "./attention-rows";
import { notesByMessage } from "./home-ai-briefing";
import type { AttentionNote } from "@nichols/briefing/domain";

const MORE_LINK = "inline-flex items-center py-1 text-small text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-md:min-h-11";

/** One company's line inside a section: its own name, then its own text. Never a text of two companies. */
export function LaneNotice({ company, children, testId = "group-lane-notice" }: { company: string; children: React.ReactNode; testId?: string }) {
  return (
    <p data-testid={testId} className="text-small text-muted-foreground">
      <span className="font-medium text-foreground">{company}</span>
      {": "}
      {children}
    </p>
  );
}

/** Where a notice about a company's connections leads: its own Settings for owner and admin_technical, plain text for everyone else. */
function SettingsLink({ laneId, isAdmin, children }: { laneId: string; isAdmin: boolean; children: React.ReactNode }) {
  return isAdmin ? (
    <Link href={laneHref(laneId, "settings")} className="text-primary underline-offset-2 hover:underline">
      {children}
    </Link>
  ) : (
    <>{children}</>
  );
}

export async function GroupAttention({ results, now }: { results: readonly Promise<LaneResult<BriefingRead>>[]; now: Date }) {
  const all = await settled(results);
  const companies: Company[] = all.map(({ laneId, laneName }) => ({ laneId, laneName }));
  const label = (c: Company) => chipLabel(c, companies);
  const lanes: AttentionLane[] = [];
  const notes = new Map<string, Map<string, AttentionNote>>();
  for (const r of all) {
    if (r.state !== "ok" || !r.value.mailShown || !r.value.mail.access) continue;
    lanes.push({ laneId: r.laneId, laneName: r.laneName, mail: r.value.mail, freshHours: r.value.brief.config.attention.fresh_hours });
    notes.set(r.laneId, notesByMessage(r.value.saved));
  }
  const merged = mergeAttention(lanes);
  // A company is "failed" for this section when its whole read failed (and it shows mail, or nothing is known) or only its mail part did. Its line is drawn; an empty-state sentence is not.
  const unavailable = all.filter(mailFailed);
  const readable = all.flatMap((r) => (r.state === "ok" && r.value.mailShown && r.value.mail.access ? [{ r, read: r.value }] : []));
  const n = merged.contributing.length;
  const note = n === 0 ? undefined : `Top 5 across ${String(n)} ${n === 1 ? "company" : "companies"} ${merged.commonFreshHours !== null ? `from the last ${freshWindowText(merged.commonFreshHours)}` : "from each company's attention window"}`;
  return (
    <PageSection title="Needs your attention" {...(note ? { note } : {})}>
      <div className="flex flex-col gap-3" data-testid="group-attention">
        {unavailable.map((r) => (
          <LaneNotice key={r.laneId} company={label(r)} testId="group-lane-unavailable">
            could not be loaded. Reload in a minute.
          </LaneNotice>
        ))}
        {merged.rows.length > 0 ? (
          <ol role="list" data-testid="attention-list" className="flex flex-col divide-y divide-border">
            {merged.rows.map((row, index) => (
              <AttentionRow
                key={`${row.laneId}:${row.item.key}`}
                laneId={row.laneId}
                a={row.item}
                index={index}
                mailbox={row.mailbox}
                sourceTag={row.source}
                showMailbox={row.showMailbox}
                labelled={row.labelled}
                now={now}
                {...(notes.get(row.laneId) ? { notes: notes.get(row.laneId) as Map<string, AttentionNote> } : {})}
                tz={HOME_TZ}
                phoneRows={Number.POSITIVE_INFINITY}
                company={{ name: label(row) }}
              />
            ))}
          </ol>
        ) : n > 0 && unavailable.length === 0 && readable.every(({ read }) => noMailbox(read)) ? null /* no company has a mailbox: only the "no mailbox connected" lines below, no claim that mail was read */ : n > 0 && unavailable.length === 0 ? (
          <p className="text-body text-muted-foreground">Nothing new needs you in the mail that was read (newsletters, calendar invitations, auto-replies, codes and automated alerts are left out).</p>
        ) : unavailable.length === 0 ? (
          <EmptyState title="No mail to show" description="No company shows mail to you here." className="border-0 bg-transparent px-0 py-6" />
        ) : null}
        {merged.moreIn.map((m) => (
          <Link key={`more:${m.laneId}`} href={laneHref(m.laneId, "inbox")} data-testid="group-more-in" className={MORE_LINK}>
            {String(m.count)} more in {label(m)} <span aria-hidden>{"→"}</span>
          </Link>
        ))}
        {merged.waitingIn.map((m) => (
          <Link key={`waiting:${m.laneId}`} href={`${laneHref(m.laneId, "inbox")}?view=waiting`} data-testid="group-waiting-in" className={MORE_LINK}>
            {String(m.count)} older waiting in {label(m)} <span aria-hidden>{"→"}</span>
          </Link>
        ))}
        {readable.flatMap(({ r, read }) =>
          noMailbox(read)
            ? [
                <LaneNotice key={`nomail:${r.laneId}`} company={label(r)} testId="group-no-mailbox">
                  <SettingsLink laneId={r.laneId} isAdmin={read.isAdmin}>
                    no mailbox connected
                  </SettingsLink>
                </LaneNotice>,
              ]
            : needsMailReconnect(read)
              ? [
                  <LaneNotice key={`reconnect:${r.laneId}`} company={label(r)} testId="group-reconnect">
                    <SettingsLink laneId={r.laneId} isAdmin={read.isAdmin}>
                      {read.brief.coverageLine}
                    </SettingsLink>
                  </LaneNotice>,
                ]
              : [],
        )}
      </div>
    </PageSection>
  );
}
