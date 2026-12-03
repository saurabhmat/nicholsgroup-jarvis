"use client";
// A sign-out form that first removes this tab's unsent drafts (T-234 part 3): the next person on the tab must not find them; it ends in a full page load of /sign-in (lib/sign-out.ts).
import type { ReactNode } from "react";
import { endSessionAndLeave } from "@/lib/sign-out";

export function SignOutForm({ action, children }: { action: (formData: FormData) => void | Promise<void>; children: ReactNode }) {
  return (
    <form
      action={(formData) => endSessionAndLeave(action, formData)}
    >
      {children}
    </form>
  );
}
