"use client";
// The project ranking of the Tasks page (T-379 draws only the READ side: the rank badge). The ranking editor, the rank select and the rank menu of the source (PriorityEditor.tsx) come with the
// ranking task (T-380), which adds them to this file behind the same props; nothing here writes anything.
import { cn } from "@nichols/ui";

/** Rank badge, e.g. "#1" (or "#1 PKG" when two companies have ranked boards on the dashboard): shared by the sidebar, the project table and the board header. */
export function RankBadge({ rank, code, className }: { rank: number | undefined; code?: string | undefined; className?: string }) {
  if (!rank) return null;
  return (
    <span
      title={code ? `Priority project #${String(rank)} (${code})` : `Priority project #${String(rank)}`}
      className={cn("inline-flex h-5 flex-shrink-0 items-center justify-center rounded-md px-1.5 text-[11px] font-bold tabular-nums", rank === 1 ? "bg-amber-400 text-amber-950" : "bg-indigo-100 text-indigo-700", className)}
    >
      #{rank}
      {code ? <span className="ml-1 font-semibold opacity-80">{code}</span> : null}
    </span>
  );
}
