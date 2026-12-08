"use client";
// T-387: while a company chosen in the company list loads, the shell this tab already drew stays on screen (the side menu, the company list with the chosen name, the tabs), with the page skeleton
// in the content area. Without a remembered shell (a reload, a typed address, the first page after sign-in) it draws its children: the static placeholder, exactly as before.
// The memory is empty on every full page load, so the server's HTML and the browser's first render always agree (both draw the children).
import { useState, type ReactNode } from "react";
import { AppShell } from "@nichols/ui";
import { endSessionAndLeave } from "@/lib/sign-out";
import { recallShell } from "@/lib/shell-memory";
import { NextLink } from "./shell";
import { ThemeToggle } from "./theme-toggle";

export function RememberedShell({ skeleton, children }: { skeleton: ReactNode; children: ReactNode }) {
  // Read once, when this placeholder is first drawn: the choice that led here.
  const [shell] = useState(recallShell);
  if (!shell) return <>{children}</>;
  return (
    <div data-testid="shell-remembered" className="contents">
      <AppShell {...shell} signOut={(formData) => endSessionAndLeave(shell.signOut, formData)} Link={NextLink} menuExtra={<ThemeToggle />}>
        {skeleton}
      </AppShell>
    </div>
  );
}
