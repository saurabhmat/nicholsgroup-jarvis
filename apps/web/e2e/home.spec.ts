// T-200: Home v1. Today's meetings and the attention queue from synthetic rows inserted into the LOCAL database only, on
// a synthetic Google connection of its own; assertions look only for the synthetic titles. (Playwright's global setup
// resets the local database first, like every e2e run.) A finance-only viewer sees none of it. No Google call is made.
// T-356: run this file WITHOUT the group fixture (`GROUP_SEED=1` gives the company a second mailbox and named senders, which changes what the owner's Home shows): under the fixture the file is skipped, with this reason.
import { expect, test, type Page } from "@playwright/test";
import { completeMfa, expectLaneHome, nextTotpWindow, signInWithEmailCode } from "./helpers";
import { clearMailbox } from "./mailpit";
import { personas } from "./personas";
import { sql } from "../scripts/e2e-sql.mjs";

const CID = "00000000-0000-4000-8000-000000000200";
const MEETING = "Synthetic e2e standup";
const ALL_DAY = "Synthetic e2e offsite";

async function signIn(page: Page, email: string): Promise<void> {
  await clearMailbox();
  await signInWithEmailCode(page, email);
  await nextTotpWindow(page);
  await completeMfa(page, email);
  await expectLaneHome(page);
}

test.skip(() => process.env.GROUP_SEED === "1", "home.spec.ts checks the company Home of the plain seed: run it without GROUP_SEED (T-356)");

const cleanup = () =>
  sql(`delete from cal.event_index where connection_id = '${CID}';
       delete from comms.message_index where connection_id = '${CID}';
       delete from core.connections where id = '${CID}';`);

// A timed meeting 20 minutes ahead (seeded after sign-in, so it is still upcoming when the page loads), an all-day
// event for today in New York, three unread important inbox messages and one already read.
const seed = () =>
  sql(`insert into core.connections (id, lane_id, provider, external_account_id, status, owner_user_id) values ('${CID}', 'PKG', 'google', 'home-e2e@example.test', 'active', (select id from auth.users where email = 'owner@example.test'));
       insert into cal.event_index (lane_id, connection_id, provider, calendar_id, event_id, title, location, online_meeting_url, start_at, end_at, all_day, start_date, end_date, status, attendees, source_updated_at)
       values ('PKG', '${CID}', 'google', 'primary', 'e2e-m1', '${MEETING}', 'Synthetic room', 'https://meet.example.test/e2e',
               now() + interval '20 minutes', now() + interval '30 minutes', false, null, null, 'confirmed', '[]', now());
       insert into cal.event_index (lane_id, connection_id, provider, calendar_id, event_id, title, location, online_meeting_url, start_at, end_at, all_day, start_date, end_date, status, attendees, source_updated_at)
       select 'PKG', '${CID}', 'google', 'primary', 'e2e-m2', '${ALL_DAY}', null, null,
              (d::timestamp at time zone 'America/New_York'), ((d + 1)::timestamp at time zone 'America/New_York'), true, d, d + 1, 'confirmed', '[]', now()
       from (select (now() at time zone 'America/New_York')::date as d) t;
       insert into comms.message_index (lane_id, connection_id, provider, message_id, from_address, to_recipients, subject, received_at, is_read, is_important, folder, labels, deleted, source_updated_at)
       select 'PKG', '${CID}', 'google', 'e2e-' || g, 'sender@example.test', case when g = 4 then '[{"address": "home-e2e@example.test"}]'::jsonb else '[]'::jsonb end, 'Synthetic subject ' || g, now() - interval '1 minute', g = 4, true, 'INBOX', '{}', false, now()
       from generate_series(1, 4) g;`);

test.beforeEach(() => {
  cleanup();
});
test.afterAll(cleanup);

test("owner: today's calendar, Next 7 days, the rule-based attention list (no KPI strip, T-345)", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "owner persona is the desktop project's member");
  test.setTimeout(150_000);
  // The timed meeting must still be today in New York when the page loads.
  const nyHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date()));
  test.skip(nyHour >= 23, "too close to New York midnight for a meeting 20 minutes ahead to be today");
  await signIn(page, personas(info).member);
  seed();
  await page.goto("/PKG");

  const meetings = page.getByRole("region", { name: "Today's calendar" });
  await expect(meetings.getByText(MEETING)).toBeVisible({ timeout: 30_000 });
  await expect(meetings.getByText(ALL_DAY)).toBeVisible();
  await expect(meetings.getByText("Synthetic room")).toBeVisible();
  await expect(meetings.getByRole("link", { name: "Join" }).first()).toHaveAttribute("href", /^https:\/\//);
  await expect(meetings.getByRole("link", { name: "Join" }).first()).toHaveAttribute("rel", "noopener noreferrer");

  // T-231b: "Needs your attention" lists threads by rule (subject, reason, source) instead of counts; the read message is
  // not listed (nothing unread, nothing waiting).
  const attention = page.getByRole("region", { name: "Needs your attention" });
  await expect(attention.getByText("Synthetic subject 1")).toBeVisible();
  // T-235 part 2: the sender's name and domain (never the raw "to <mailbox>" with one mailbox), the glance panel on top.
  // The synthetic sender has no display name, so the name IS the address and no separate company part is drawn (stale line fixed with T-345).
  await expect(attention.getByTestId("attention-sender").first()).toContainText("sender@example.test");
  await expect(attention.getByTestId("attention-company")).toHaveCount(0);
  await expect(attention.getByTestId("attention-mailbox")).toHaveCount(0);
  await expect(attention.getByRole("region", { name: "Today at a glance" })).toBeVisible();
  await expect(attention.getByTestId("attention-view-all")).toContainText(/^View all in Mail · \d+ need attention/);
  // T-234 part 2: each item has Reply and Open; Open goes to the thread in Jarvis (never a Google page).
  const firstItem = attention.getByTestId("attention-item").first();
  await expect(firstItem.getByTestId("attention-reply")).toBeVisible(); // the owner's Reply is a drawer button (T-235 part 3)
  await expect(firstItem.getByTestId("attention-open")).toHaveAttribute("href", /^\/PKG\/inbox\/[A-Za-z0-9_-]+$/);
  // Reply sits above the stretched link: for the owner (a button) a click opens the drawer and the URL is unchanged; for a role
  // that cannot send, Reply is a plain link to the same thread as Open.
  const homeUrl = page.url();
  const replyEl = firstItem.getByTestId("attention-reply");
  if ((await replyEl.evaluate((n) => n.tagName)) === "BUTTON") {
    await replyEl.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(page.url()).toBe(homeUrl);
    await page.keyboard.press("Escape");
  } else {
    await replyEl.click();
    await expect(page).toHaveURL(/\/PKG\/inbox\/[A-Za-z0-9_-]+$/);
    await page.goBack();
  }
  // The whole row opens the thread (stretched link): clicking the subject text, not the Open link, navigates.
  // A real mouse click at the subject's position (the Open link's ::after overlay is the topmost element there, which is the
  // point of the stretched link; Playwright's locator click would refuse because the overlay "intercepts" it).
  const subjectBox = await firstItem.getByTestId("attention-subject").boundingBox();
  if (!subjectBox) throw new Error("subject not laid out");
  await page.mouse.click(subjectBox.x + subjectBox.width / 2, subjectBox.y + subjectBox.height / 2);
  await expect(page).toHaveURL(/\/PKG\/inbox\/[A-Za-z0-9_-]+$/);
  await page.goBack();
  await expect(attention.getByText("Synthetic subject 1")).toBeVisible();
  // The read message is still unanswered and addressed to the owner's mailbox (T-240: in its To), so it counts as waiting on the owner, with that chip.
  const readItem = attention.getByTestId("attention-item").filter({ hasText: "Synthetic subject 4" });
  await expect(readItem).toHaveCount(1);
  await expect(readItem).toContainText("Waiting on you");
  // T-234 part 1: Coverage is no longer on Home (Settings -> Connections); Next 7 days is collapsed until clicked.
  await expect(page.getByTestId("coverage-line")).toHaveCount(0);
  const next7 = page.getByRole("button", { name: /Next 7 days/ });
  await expect(next7).toHaveAttribute("aria-expanded", "false");
  await next7.click();
  await expect(next7).toHaveAttribute("aria-expanded", "true");
  // T-234 part 5: the header says when the data was read (silent text, absolute time in the title), and an expanded section
  // survives a full reload (sessionStorage, per company and user).
  await expect(page.getByTestId("home-updated")).toHaveText(/^Updated (just now|\d+ min ago)$/);
  await expect(page.getByTestId("home-updated")).toHaveAttribute("title", /^Data read at /);
  // A real router.refresh() (Next's own app router, as the 5-minute timer calls it): the expanded section stays open and the
  // data-read time moves on. (The Reply drawer is not covered here: the owner persona's Reply needs a live Google mailbox.)
  const readAt = await page.getByTestId("home-updated").getAttribute("title");
  await page.waitForTimeout(1100); // the title has a seconds resolution
  const refreshed = await page.evaluate(() => {
    const r = (window as unknown as { next?: { router?: { refresh?: () => void } } }).next?.router;
    if (!r?.refresh) return false;
    r.refresh();
    return true;
  });
  expect(refreshed, "window.next.router.refresh must exist in this Next build").toBe(true);
  await expect(page.getByTestId("home-updated")).not.toHaveAttribute("title", readAt ?? "");
  await expect(page.getByRole("button", { name: /Next 7 days/ })).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(page.getByRole("button", { name: /Next 7 days/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("home-updated")).toHaveText("Updated just now");
  // T-345 (D-102 (a)): Home draws no QuickBooks figure, strip or Connect line, whatever the connection state; the Finance page has them.
  await expect(page.getByTestId("kpi-tile")).toHaveCount(0);
  await expect(page.getByTestId("qb-strip")).toHaveCount(0);
  await expect(page.getByTestId("kpi-connect")).toHaveCount(0);
  await expect(page.getByTestId("home-kpi-slot")).toHaveCount(0);
  await expect(page.getByTestId("home-finance-slot")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(/book balance/i);
});

// T-356: since T-247 (Nov 24, 2026) the calendar and the mail on Home are each person's OWN (the `own_mail` view, which every role holds), so the view-only person has a calendar section of their own, and it is
// empty ("Nothing scheduled today."), where the page used to say "No calendar to show". The page is right; the expectation was older. What matters stays checked: nothing of the OWNER's meetings or mail is shown.
test("a finance-only viewer sees their own (empty) calendar and nothing of the owner's meetings or mail", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the viewer persona is the desktop project's second member");
  test.setTimeout(150_000);
  await signIn(page, personas(info).secondMember);
  seed();
  await page.goto("/PKG");
  const meetings = page.getByRole("region", { name: "Today's calendar" });
  await expect(meetings.getByText("Nothing scheduled today.")).toBeVisible({ timeout: 30_000 });
  await expect(meetings.getByText("No calendar to show")).toHaveCount(0);
  const body = page.locator("body");
  await expect(body).not.toContainText(MEETING);
  await expect(body).not.toContainText(ALL_DAY);
  // The owner's mailbox holds three unread important mails ("3 unread important emails ..."). The view-only person's own count is zero, and the page says so in words: no number may appear.
  await expect(body).not.toContainText(/\d+\s+unread important/);
  await expect(body).toContainText("No unread important email in the last 24 hours.");
  await expect(body).not.toContainText("Synthetic subject");
});

test("phone: Home fits 390 px (no horizontal scroll), 44 px row targets, no figure row", async ({ page }, info) => {
  test.skip(info.project.name === "desktop", "phone viewport only");
  test.setTimeout(150_000);
  await signIn(page, personas(info).member);
  seed();
  await page.goto("/PKG");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
  // T-235: Reply and Open are at least 44 px high on a phone. The phone project's member is finance_operator (personas.ts), who
  // may have no comms view, so no attention rows and no Reply; the 44 px checks run only for the elements that exist
  // (Open always with a row, Reply when the role can see the mail). The scroll checks below always run.
  const row = page.getByTestId("attention-item").first();
  if ((await page.getByTestId("attention-item").count()) > 0) {
    for (const el of [row.getByTestId("attention-open"), row.getByTestId("attention-reply")]) {
      if ((await el.count()) > 0) expect((await el.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // T-345: no figure row on Home at all (no tiles, no Connect line, no row slot).
  await expect(page.getByTestId("kpi-tile")).toHaveCount(0);
  await expect(page.getByTestId("kpi-connect")).toHaveCount(0);
  await expect(page.getByTestId("home-kpi-slot")).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
