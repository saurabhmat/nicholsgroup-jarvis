// T-387: what the browser tab remembers of the shell it last drew, so a change of company keeps the side menu, the company list and the tabs on screen while the
// server answers (before: the whole screen was replaced by a grey placeholder until the company check came back).
//
// Module memory only: nothing is stored in the browser, and a reload or a sign-out (a full page load, lib/sign-out.ts) empties it. What is kept is what the shell
// already drew for this person: the brand, the company list (codes and names), the group's name, the first name, and per company the menu entries it hides.
// It is a picture, never a permission: the real shell replaces it as soon as the server's company check answers, and every link in it is checked on the server.
import { GROUP_BASE, GROUP_FIXED_PAGES, groupScope, type AppShellProps, type NavKey, type ShellBrand, type ShellLane } from "@nichols/ui";
import { MODULE_NAV_KEYS } from "./module-nav";

export type ShellSeen = {
  brand: ShellBrand;
  lanes: readonly ShellLane[];
  /** The group's name when this person is offered the group view. */
  groupName?: string;
  firstName?: string;
  now?: Date;
  signOut: (formData: FormData) => void | Promise<void>;
};

/** The shell to draw while the chosen company (or the group) loads. */
export type RememberedShell = Pick<AppShellProps, "brand" | "lanes" | "scope" | "group" | "pathname" | "hiddenKeys" | "pendingKeys" | "firstName" | "now" | "signOut" | "latePages">;

/** How long a noted choice counts: a navigation that has not drawn anything by then is not this one any more. */
export const SWITCH_NOTE_MS = 10_000;
const LANE_HOME = /^\/[A-Z]{1,8}$/;
/** The group's optional pages when they were never seen in this tab: never settles, so their places stay placeholders until the real shell arrives. */
const UNKNOWN_PAGES = new Promise<readonly NavKey[]>(() => undefined);

let seen: ShellSeen | null = null;
const menus = new Map<string, readonly NavKey[]>();
let groupPages: Promise<readonly NavKey[]> | null = null;
let target: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Called by the real shell each time it is drawn; `lane` when it is a company's shell (the entries that company hides). */
export function rememberShell(shell: ShellSeen, lane?: { laneId: string; hiddenKeys: readonly NavKey[] }): void {
  seen = shell;
  if (lane) menus.set(lane.laneId, lane.hiddenKeys);
}

/** The group's optional pages, once the list has arrived (the promise itself is kept: it is settled, so the remembered shell draws them at once). */
export function rememberGroupPages(pages: Promise<readonly NavKey[]>): void {
  void pages.then(
    () => (groupPages = pages),
    () => undefined,
  );
}

/** A company (or the group) was chosen in the company list: `href` is that link's own address. Anything that is not a company's Home or the group's Home is ignored. */
export function noteSwitch(href: string | null): void {
  clearSwitch();
  if (href === null || (href !== GROUP_BASE && !LANE_HOME.test(href))) return;
  target = href;
  timer = setTimeout(clearSwitch, SWITCH_NOTE_MS);
}

/** The choice was used (the real shell is drawn) or is too old. */
export function clearSwitch(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  target = null;
}

/** The shell for the choice just made, or null: nothing remembered (a reload, a typed address), no choice noted, or a choice this person's list does not have. */
export function recallShell(): RememberedShell | null {
  if (!seen || target === null) return null;
  const base = { brand: seen.brand, lanes: seen.lanes, signOut: seen.signOut, pathname: target, ...(seen.firstName ? { firstName: seen.firstName } : {}), ...(seen.now ? { now: seen.now } : {}) };
  if (target === GROUP_BASE) {
    if (!seen.groupName) return null;
    return { ...base, scope: groupScope(seen.groupName, GROUP_FIXED_PAGES), latePages: groupPages ?? UNKNOWN_PAGES };
  }
  const laneId = target.slice(1);
  if (!seen.lanes.some((l) => l.laneId === laneId)) return null;
  const hidden = menus.get(laneId);
  return {
    ...base,
    scope: { kind: "lane", laneId },
    ...(seen.groupName ? { group: { name: seen.groupName, href: GROUP_BASE } } : {}),
    // A company not opened in this tab yet: the entries a company can hide are placeholders until the real shell says which it shows.
    ...(hidden ? { hiddenKeys: hidden } : { pendingKeys: MODULE_NAV_KEYS }),
  };
}

/** Empties the memory (tests). */
export function forgetShell(): void {
  clearSwitch();
  seen = null;
  menus.clear();
  groupPages = null;
}

const LIST = '[data-slot="lane-switcher"]';

/**
 * Listens on the document for the company list (both copies: side menu and phone header). Returns the function that removes the listeners.
 *  - The pointer reaches the list, it gets the focus, or a finger touches it: `prefetch` is called once for each address in `homes` (the other companies' Homes and the group's), so the
 *    page frame is already in the browser when the choice is made.
 *  - A plain click on one of its links (this tab, no modifier key): the choice is noted for `recallShell`. Nothing is prevented or changed: the link navigates as before.
 */
export function watchCompanyList(doc: Document, homes: readonly string[], prefetch: (href: string) => void): () => void {
  const within = (e: Event): Element | null => (e.target instanceof Element ? e.target.closest(LIST) : null);
  let warmed = false;
  const warm = (e: Event) => {
    if (warmed || !within(e)) return;
    warmed = true;
    for (const href of homes) {
      try {
        prefetch(href);
      } catch {
        // reading ahead is only a speed-up
      }
    }
  };
  const onClick = (e: Event) => {
    if (!(e instanceof MouseEvent) || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>(`${LIST} a[href]`) : null;
    if (!link) return;
    const frame = (link.getAttribute("target") ?? "").toLowerCase();
    if (frame !== "" && frame !== "_self") return;
    noteSwitch(link.getAttribute("href"));
  };
  doc.addEventListener("pointerover", warm, { passive: true });
  doc.addEventListener("focusin", warm);
  doc.addEventListener("touchstart", warm, { passive: true });
  doc.addEventListener("click", onClick, true);
  return () => {
    doc.removeEventListener("pointerover", warm);
    doc.removeEventListener("focusin", warm);
    doc.removeEventListener("touchstart", warm);
    doc.removeEventListener("click", onClick, true);
  };
}
