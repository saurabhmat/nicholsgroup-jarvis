// Closing behaviour for the app's floating menus (T-304): the company list in the side menu and the phone header, and the
// calendar's floating event panels. Each is a native <details data-menu> rendered on the server, so it opens and works with
// JavaScript off; the browser alone never closes one, which left the company list open over the menu after a company was
// chosen (the layout stays mounted across a client navigation, and so does the element's open state).
//
// One set of document listeners, installed once by <MenuDismiss/> in the shell, closes an open menu when:
//   - a link inside it is activated in this tab (the choice was made; a link that opens a new tab leaves it open);
//   - the pointer goes down, or the focus moves, anywhere outside it;
//   - Escape is pressed (the focus returns to the menu's own button when it was inside);
//   - the browser goes back or forward.
// A <details> without `data-menu` (a collapsible page section, an inline event) is never touched: those are meant to stay open.
// Nothing here reads content, stores anything or changes what a menu shows.

export const MENU_ATTRIBUTE = "data-menu";
const OPEN_MENUS = `details[${MENU_ATTRIBUTE}][open]`;

const openMenus = (doc: Document): HTMLDetailsElement[] => Array.from(doc.querySelectorAll<HTMLDetailsElement>(OPEN_MENUS));

const nodeOf = (target: EventTarget | null): Node | null => (target instanceof Node ? target : null);

/** Closes every open menu that does not contain `keep` (all of them when `keep` is null). */
export function closeMenus(doc: Document, keep: Node | null = null): void {
  for (const menu of openMenus(doc)) {
    if (keep && menu.contains(keep)) continue;
    menu.open = false;
  }
}

/** Installs the listeners on a document and returns the function that removes them. */
export function installMenuDismiss(doc: Document): () => void {
  const view = doc.defaultView;

  const onPointerDown = (e: Event) => closeMenus(doc, nodeOf(e.target));

  const onFocusIn = (e: Event) => closeMenus(doc, nodeOf(e.target));

  // A link inside an open menu: the navigation goes ahead (nothing is prevented); the menu closes with it. Only for a plain
  // activation that leaves this page: a link that opens a new tab (target, or Ctrl / Cmd / Shift / middle click) keeps the
  // person here, so the panel they were reading stays open.
  const onClick = (e: Event) => {
    const target = nodeOf(e.target);
    const element = target instanceof Element ? target : (target?.parentElement ?? null);
    const link = element?.closest<HTMLAnchorElement>("a[href]");
    if (!link) return;
    const frame = (link.getAttribute("target") ?? "").toLowerCase();
    if (frame !== "" && frame !== "_self") return;
    if (e instanceof MouseEvent && (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
    const menu = link.closest<HTMLDetailsElement>(`details[${MENU_ATTRIBUTE}]`);
    if (menu) menu.open = false;
  };

  const onKeyDown = (e: Event) => {
    if (!(e instanceof KeyboardEvent) || e.key !== "Escape" || e.isComposing) return;
    const menus = openMenus(doc);
    if (menus.length === 0) return;
    const active = doc.activeElement;
    for (const menu of menus) {
      const hadFocus = active !== null && menu.contains(active);
      menu.open = false;
      if (hadFocus) menu.querySelector<HTMLElement>(":scope > summary")?.focus();
    }
  };

  const onPopState = () => closeMenus(doc);

  doc.addEventListener("pointerdown", onPointerDown);
  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("click", onClick);
  doc.addEventListener("keydown", onKeyDown);
  view?.addEventListener("popstate", onPopState);
  return () => {
    doc.removeEventListener("pointerdown", onPointerDown);
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("click", onClick);
    doc.removeEventListener("keydown", onKeyDown);
    view?.removeEventListener("popstate", onPopState);
  };
}
