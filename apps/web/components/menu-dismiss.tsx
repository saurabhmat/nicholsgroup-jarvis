"use client";
// Mounted once in the shell (T-304): closes the app's floating menus (<details data-menu>) on a choice, an outside click or
// tap, a focus move, Escape and back/forward. It draws nothing. The behaviour is in lib/menu-dismiss.ts.
import { useEffect } from "react";
import { installMenuDismiss } from "@/lib/menu-dismiss";

export function MenuDismiss() {
  useEffect(() => installMenuDismiss(document), []);
  return null;
}
