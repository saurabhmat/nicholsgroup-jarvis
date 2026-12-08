import { PageSkeleton } from "./page-skeleton";
import { RememberedShell } from "./remembered-shell";

/**
 * T-276: what a typed address or a reload shows while the shell's reads finish (it used to be nothing at all). Static and data-free: nothing of the request and no clock
 * is read, so it is part of the prerendered shell. The side menu's column (same width and colour as the real one, from md) and the same
 * skeleton the pages use; the real shell replaces it when the lane check answers.
 * T-387: after a choice in the company list the browser draws the shell it already has instead (the menu and the company list stay on screen), with the same skeleton in
 * the content area; see RememberedShell. On a reload or a typed address there is nothing to draw from, and this placeholder is shown as before.
 */
export function ShellFallback() {
  return (
    <RememberedShell skeleton={<PageSkeleton />}>
      <div data-testid="shell-fallback" className="flex min-h-dvh flex-col md:flex-row">
        <div aria-hidden data-slot="side-menu-fallback" className="hidden w-60 min-w-60 shrink-0 bg-sidebar md:block" />
        <div className="w-full min-w-0 max-w-content flex-1 p-4 pb-24 md:px-8 md:py-8">
          <PageSkeleton />
        </div>
      </div>
    </RememberedShell>
  );
}
