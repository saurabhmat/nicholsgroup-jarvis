// @vitest-environment jsdom
// T-304: a floating menu (<details data-menu>) closes on a choice, an outside pointer or focus, Escape and back/forward;
// a plain <details> is never touched.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeMenus, installMenuDismiss, MENU_ATTRIBUTE } from "./menu-dismiss";

const PAGE = `
  <button id="outside">Outside</button>
  <a id="outside-link" href="/PKG/inbox">Inbox</a>
  <details id="menu" data-menu="" open>
    <summary id="menu-button">Pub K Group</summary>
    <ul>
      <li><a id="choice" href="/NC"><span id="choice-text">Nichols Capital</span></a></li>
      <li><button id="inside-button">Not a link</button></li>
    </ul>
  </details>
  <details id="second" data-menu="" open><summary id="second-button">Event</summary><p id="second-body">Panel</p><a id="join" href="https://meet.example.test/x" target="_blank" rel="noreferrer">Join</a></details>
  <details id="section" open><summary>Drafts and deadlines</summary><a id="section-link" href="/PKG/approvals">Open</a></details>
`;

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const isOpen = (id: string) => el<HTMLDetailsElement>(id).open;
const fire = (id: string, type: string) => el(id).dispatchEvent(new Event(type, { bubbles: true }));

let remove: () => void;

beforeEach(() => {
  document.body.innerHTML = PAGE;
  remove = installMenuDismiss(document);
});

afterEach(() => {
  remove();
  document.body.innerHTML = "";
});

describe("installMenuDismiss", () => {
  it("the marker is the attribute the components set", () => {
    expect(MENU_ATTRIBUTE).toBe("data-menu");
    expect(el("menu").hasAttribute(MENU_ATTRIBUTE)).toBe(true);
  });

  it("choosing a link inside a menu closes that menu and lets the navigation go ahead", () => {
    const click = new Event("click", { bubbles: true, cancelable: true });
    el("choice-text").dispatchEvent(click);
    expect(isOpen("menu")).toBe(false);
    expect(click.defaultPrevented).toBe(false);
    expect(isOpen("second")).toBe(true);
  });

  it("a link that opens a new tab leaves its menu open: by target, or by Ctrl, Cmd, Shift, Alt or a middle click", () => {
    fire("join", "click");
    expect(isOpen("second")).toBe(true);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      el("choice").dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
      expect(isOpen("menu")).toBe(true);
    }
    el("choice").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(isOpen("menu")).toBe(false);
  });

  it("an explicit same-tab target still closes the menu", () => {
    el("choice").setAttribute("target", "_self");
    fire("choice", "click");
    expect(isOpen("menu")).toBe(false);
  });

  it("a click on something inside a menu that is not a link leaves it open", () => {
    fire("inside-button", "click");
    expect(isOpen("menu")).toBe(true);
  });

  it("a pointer press outside closes every open menu", () => {
    fire("outside", "pointerdown");
    expect(isOpen("menu")).toBe(false);
    expect(isOpen("second")).toBe(false);
  });

  it("a pointer press inside one menu keeps it and closes the others", () => {
    fire("second-body", "pointerdown");
    expect(isOpen("second")).toBe(true);
    expect(isOpen("menu")).toBe(false);
  });

  it("a press on a menu's own button is left to the browser (no double toggle)", () => {
    fire("menu-button", "pointerdown");
    expect(isOpen("menu")).toBe(true);
  });

  it("focus moving outside closes the menus; focus inside keeps that one", () => {
    fire("choice", "focusin");
    expect(isOpen("menu")).toBe(true);
    expect(isOpen("second")).toBe(false);
    fire("outside-link", "focusin");
    expect(isOpen("menu")).toBe(false);
  });

  it("Escape closes the menus and returns the focus to the button of the one that held it", () => {
    el("choice").focus();
    expect(document.activeElement).toBe(el("choice"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(isOpen("menu")).toBe(false);
    expect(isOpen("second")).toBe(false);
    expect(document.activeElement).toBe(el("menu-button"));
  });

  it("Escape with the focus elsewhere closes the menus and does not move the focus", () => {
    el("outside").focus();
    // The focus move itself closes them; open one again to test the key alone.
    el<HTMLDetailsElement>("menu").open = true;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(isOpen("menu")).toBe(false);
    expect(document.activeElement).toBe(el("outside"));
  });

  it("Escape while text is being composed (an input method) is left alone", () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }));
    expect(isOpen("menu")).toBe(true);
  });

  it("other keys do nothing", () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(isOpen("menu")).toBe(true);
    expect(isOpen("second")).toBe(true);
  });

  it("back or forward closes the menus", () => {
    window.dispatchEvent(new Event("popstate"));
    expect(isOpen("menu")).toBe(false);
    expect(isOpen("second")).toBe(false);
  });

  it("a collapsible section (no data-menu) is never closed", () => {
    fire("outside", "pointerdown");
    fire("outside-link", "focusin");
    fire("section-link", "click");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.dispatchEvent(new Event("popstate"));
    expect(isOpen("section")).toBe(true);
  });

  it("after removal nothing is closed any more", () => {
    remove();
    fire("outside", "pointerdown");
    fire("outside-link", "focusin");
    fire("choice", "click");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.dispatchEvent(new Event("popstate"));
    expect(isOpen("menu")).toBe(true);
    expect(isOpen("second")).toBe(true);
    remove = () => undefined;
  });
});

describe("closeMenus", () => {
  it("closes all, or all but the one that contains the given node", () => {
    closeMenus(document, el("second-body"));
    expect(isOpen("menu")).toBe(false);
    expect(isOpen("second")).toBe(true);
    closeMenus(document);
    expect(isOpen("second")).toBe(false);
    expect(isOpen("section")).toBe(true);
  });
});
