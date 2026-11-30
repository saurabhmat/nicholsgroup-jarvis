// Group Home: "Needs your attention" across the companies (T-308, docs/specs/group-view.md 9.4, 9.8). Server component. It receives each company's ALREADY-STARTED read (one promise per
// member, from `readBriefings` in lib/group-home.ts; none rejects), waits for all of them (a merged list needs every answer, and one company failing never hides another), merges them
// with the pure `mergeAttention`, and draws rows that each carry their own company. It reads nothing itself and starts no AI run. Every link goes into `/{laneId}/...`
// of the row's own company. Nothing is added across companies: the counts shown are each company's own. Mail text (subjects, senders) is untrusted and drawn as text only.
// T-316: a row may carry company Home's own Reply control, in the row's own company and only where that company's Home would show it to this person. That is the one thing on a group
// page that can lead to a write, and only by the person's own click and submit in the drawer (a reply PROPOSAL through that company's existing route). The rows are drawn first, without
// Reply; the control is added when each company's own answer has arrived (the way company Home adds Microsoft Reply, T-276).
import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, laneHref, PageSection } from "@nichols/ui";
import { settled, type BriefingRead, type LaneResult, type ReplyRights } from "@/lib/group-home";
import { HOME_TZ } from "@/lib/home-tz";
import { mailFailed, needsMailReconnect, noMailbox } from "@/lib/group-sections";
import { chipLabel, mergeAttention, type AttentionLane, type Company } from "@/lib/group-merge";
import { freshWindowText } from "@/lib/fresh-window";
import { AttentionRow, type ReplyTarget } from "./attention-rows";
import { LaneNotice } from "./group-lane-notice";
import { ReplyAction } from "./reply-action";
import { notesByMessage } from "./home-ai-briefing";
import type { AttentionNote } from "@nichols/briefing/domain";

/** The Reply drawer's heading on the group Home: the mailbox the reply is sent from and the company it is in (a company name is never read from the message). */
export const replyTitle = (mailbox: string | undefined, company: string): string => (mailbox ? `Reply from ${mailbox} in ${company}` : `Reply in ${company}`);

const NO_RIGHTS: ReplyRights = { canReply: false, microsoft: new Set<string>() };
const MORE_LINK = "inline-flex items-center py-1 text-small text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-md:min-h-11";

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

type Rights = ReadonlyMap<string, ReplyRights>;
const NO_ANSWERS: Rights = new Map<string, ReplyRights>();

export async function GroupAttention({ results, now }: { results: readonly Promise<LaneResult<BriefingRead>>[]; now: Date }) {
  const all = await settled(results);
  // T-316: Reply on a row is company Home's control, in the row's OWN company. Whether it shows is that company's own answer for this person (`BriefingRead.reply`: owner or admin_technical, the
  // lane policy allows an email write, the Microsoft reply check; it never rejects). The answers are NOT awaited here: the rows are drawn at once without Reply (the fail-closed state) and drawn
  // again with it when every company that contributes rows has answered. No answer, or "no": the row has Open only, and says nothing about why.
  const pending: Promise<Rights> = Promise.all(
    all.flatMap((r) => (r.state === "ok" && r.value.mailShown && r.value.mail.access ? [Promise.resolve(r.value.reply).then((own): [string, ReplyRights] => [r.laneId, own ?? NO_RIGHTS], (): [string, ReplyRights] => [r.laneId, NO_RIGHTS])] : [])),
  ).then((entries) => new Map(entries));
  return (
    <Suspense fallback={<AttentionBody all={all} now={now} rights={NO_ANSWERS} />}>
      <AttentionWithReply all={all} now={now} pending={pending} />
    </Suspense>
  );
}

/** The same section once every company's Reply answer has arrived. */
async function AttentionWithReply({ pending, all, now }: { pending: Promise<Rights>; all: readonly LaneResult<BriefingRead>[]; now: Date }) {
  return <AttentionBody all={all} now={now} rights={await pending} />;
}

function AttentionBody({ all, now, rights }: { all: readonly LaneResult<BriefingRead>[]; now: Date; rights: Rights }) {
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
            {merged.rows.map((row, index) => {
              const own = rights.get(row.laneId);
              // The Reply control is built from the row's own `{ laneId, connectionId, messageId }` (the `target` AttentionRow makes from the row) and from nothing else: not the address, not another row, not the group.
              const title = replyTitle(row.mailbox, label(row));
              return (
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
                {...(own?.canReply ? { reply: (target: ReplyTarget) => <ReplyAction canReply target={target} drawerTitle={title} />, microsoftReply: own.microsoft } : {})}
              />
              );
            })}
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
