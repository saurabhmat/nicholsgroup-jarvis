// Which company is in which state for which section of the group Home (T-308 review). PURE: it reads nothing; it decides from a company's already-read result. A section draws a
// "could not be loaded" line for a company only when that company belongs to the section (it shows the module and the person holds the view), and an empty-state sentence only
// when NO company is in a failed state for that section (an outage must never read as "nothing there").
import type { BriefingRead, LaneResult } from "./group-home";

type Result = LaneResult<BriefingRead>;

/** The company's mail could not be read: the whole read failed (and the company shows mail, or nothing is known), or only its mail part did (a partial outage). */
export function mailFailed(r: Result): boolean {
  if (r.state === "unavailable") return r.shown ? r.shown.mail : true;
  return r.state === "ok" && r.value.mailShown && !r.value.mail.access && r.value.mail.unavailable === true;
}

/** The same for the company's calendar. */
export function calendarFailed(r: Result): boolean {
  if (r.state === "unavailable") return r.shown ? r.shown.calendar : true;
  return r.state === "ok" && r.value.calendarShown && !r.value.calendar.access && r.value.calendar.unavailable === true;
}

/**
 * The person holds this company's mail view: its mail was read, or only failed after the view was held (`loadBriefing` sets `unavailable` only when the Coverage rows, including the
 * "nothing set up" marker, said the mail view is held). Not the module list: for anyone but owner and admin_technical the list is unreadable and reads as "shows everything".
 */
export function hasMailView(read: BriefingRead): boolean {
  return read.mailShown && (read.mail.access || read.mail.unavailable === true);
}

/** The person holds the mail view, it was read, and no mail source is connected (Coverage's own "not connected"; no rows at all means nothing is set up). */
export function noMailbox(read: BriefingRead): boolean {
  return read.mailShown && read.mail.access && read.brief.coverage.filter((c) => c.stream === "mail").every((c) => c.state === "not_connected");
}

/** A MAIL source of this company is in error (access expired or refused). A calendar-only error is not a mail line, and no mail view means no line. */
export function needsMailReconnect(read: BriefingRead): boolean {
  return read.mailShown && read.mail.access && read.brief.coverage.some((c) => c.stream === "mail" && c.state === "error");
}
