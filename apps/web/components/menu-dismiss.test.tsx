// @vitest-environment jsdom
// T-304: the closer is mounted by the shell and works once mounted.
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MenuDismiss } from "./menu-dismiss";

afterEach(cleanup);

describe("MenuDismiss", () => {
  it("draws nothing, closes a floating menu on an outside press while mounted, and stops when unmounted", () => {
    const { container, unmount } = render(
      <>
        <MenuDismiss />
        <button data-testid="outside">Outside</button>
        <details data-menu="" open>
          <summary>Company</summary>
          <a href="https://portal.example.test/other">Other company</a>
        </details>
      </>,
    );
    const menu = container.querySelector("details") as HTMLDetailsElement;
    const outside = container.querySelector("button") as HTMLButtonElement;
    expect(container.children.length).toBe(2); // the button and the menu: the closer itself renders no element
    outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menu.open).toBe(false);
    unmount();
    document.body.innerHTML = '<button id="o">o</button><details id="m" data-menu="" open><summary>x</summary></details>';
    document.getElementById("o")?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect((document.getElementById("m") as HTMLDetailsElement).open).toBe(true);
    document.body.innerHTML = "";
  });

  it("the shell mounts it (without it the company list stays open after a company is chosen)", () => {
    const shell = readFileSync(path.join(process.cwd(), "components", "shell.tsx"), "utf8");
    expect(shell).toMatch(/import \{ MenuDismiss \} from "\.\/menu-dismiss";/);
    expect(shell).toMatch(/<MenuDismiss \/>/);
  });
});
