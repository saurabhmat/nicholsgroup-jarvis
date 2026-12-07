"use client";
// One cell of a Monday board (T-379; ported from the source's CellEditor, READ-ONLY in this task: every editor renders as its display, no control writes anything; the edit task adds the
// editors behind the same props, so `onSave` is the seam). Rule 9 (spec 13.3): every string is React text; a link only after the scheme check (http, https, mailto) with
// rel="noopener noreferrer" and target="_blank"; a colour only as #rrggbb; avatars are initials (no photo is ever requested, P-8).
import type { MondayCell, MondayColumn, MondayUser } from "@nichols/connectors/monday-pure";
import { ExternalLink } from "lucide-react";
import { cn } from "@nichols/ui";
import { initials, peopleIds, safeColor, safeHref, statusIndex } from "@/lib/tasks-view-model";

type CellProps = {
  col: MondayColumn;
  cell?: MondayCell | undefined;
  users: readonly MondayUser[];
  /** Wider layout used in the item drawer */
  full?: boolean;
};

const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const fmtDate = (s: string | null | undefined): string => (s ? new Date(`${s}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

export function Avatar({ user, name }: { user?: MondayUser | undefined; name?: string | undefined }) {
  const label = user?.name ?? name ?? "?";
  return (
    <span title={label} className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-slate-400 text-[10px] font-semibold text-white">
      {initials(label)}
    </span>
  );
}

export function StatusPill({ label, color, className }: { label: string | null; color?: string | undefined; className?: string }) {
  return (
    <span className={cn("inline-flex w-full items-center justify-center truncate rounded px-2 py-1 text-xs font-medium", label ? "text-white" : "bg-slate-100 text-slate-400", className)} style={label ? { backgroundColor: safeColor(color) } : undefined}>
      {label || "—"}
    </span>
  );
}

/** The text of a task or item name. Read-only in this task (the source's click-to-edit field comes with the edit task). */
export function InlineText({ value, multiline = false, placeholder = "—", className }: { value: string; multiline?: boolean; placeholder?: string; className?: string }) {
  return (
    <span className={cn("block min-h-[28px] w-full rounded px-1.5 py-1 text-left", multiline ? "whitespace-pre-wrap break-words" : "truncate", !value && "text-slate-400", className)} title={value || undefined}>
      {value || placeholder}
    </span>
  );
}

export default function CellEditor({ col, cell, users, full = false }: CellProps) {
  const text = cell?.text ?? "";
  const dash = <span className="text-slate-300">—</span>;
  switch (col.type) {
    case "status": {
      const current = statusIndex(cell);
      const label = col.labels?.find((l) => l.index === current);
      return (
        <span className="block w-full">
          <StatusPill label={label?.label ?? (current === null ? null : text || null)} color={label?.color} />
        </span>
      );
    }
    case "people": {
      const ids = peopleIds(cell);
      if (ids.length === 0) return text ? <span className="block min-h-[28px] truncate px-1.5 py-1" title={text}>{text}</span> : <span className="block min-h-[28px] px-1.5 py-1">{dash}</span>;
      const assigned = ids.map((id) => users.find((u) => u.id === id));
      const names = text.split(", ");
      return (
        <span className="flex min-h-[28px] w-full items-center gap-1 px-1.5 py-1">
          <span className="flex -space-x-1.5">
            {assigned.slice(0, 3).map((u, i) => (
              <Avatar key={ids[i]} user={u} name={names[i]} />
            ))}
          </span>
          {(full || ids.length === 1) && <span className="truncate text-sm">{text}</span>}
        </span>
      );
    }
    case "date": {
      const date = typeof obj(cell?.value).date === "string" ? (obj(cell?.value).date as string) : "";
      return <span className={cn("block min-h-[28px] whitespace-nowrap px-1.5 py-1 text-sm", !date && "text-slate-300")}>{date ? fmtDate(date) : "—"}</span>;
    }
    case "timeline": {
      const from = typeof obj(cell?.value).from === "string" ? (obj(cell?.value).from as string) : "";
      const to = typeof obj(cell?.value).to === "string" ? (obj(cell?.value).to as string) : "";
      return <span className={cn("block min-h-[28px] truncate px-1.5 py-1 text-sm", !from && "text-slate-300")}>{from ? `${fmtDate(from)} – ${fmtDate(to)}` : "—"}</span>;
    }
    case "long_text":
      return full ? <InlineText value={text} multiline /> : <span className={cn("block min-h-[28px] truncate px-1.5 py-1", !text && "text-slate-300")} title={text || undefined}>{text || "—"}</span>;
    case "link": {
      const url = typeof obj(cell?.value).url === "string" ? (obj(cell?.value).url as string) : "";
      const label = typeof obj(cell?.value).text === "string" ? (obj(cell?.value).text as string) : "";
      const href = safeHref(url);
      return (
        <span className="flex min-w-0 items-center gap-1">
          <span className={cn("min-h-[28px] min-w-0 flex-1 truncate px-1.5 py-1", !url && "text-slate-300")}>{url ? label || url : "—"}</span>
          {href !== null && (
            <a href={href} target="_blank" rel="noopener noreferrer" className="flex-shrink-0 text-slate-400 hover:text-blue-600" title={href}>
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="sr-only">Open link</span>
            </a>
          )}
        </span>
      );
    }
    case "checkbox":
      return <span className="mx-1.5 block min-h-[28px] py-1 text-sm">{obj(cell?.value).checked ? "✓" : dash}</span>;
    default:
      // text, numbers, email, phone and every column type this page does not know: the text Monday shows
      return text ? <span className="block min-h-[28px] truncate px-1.5 py-1 text-slate-700" title={text}>{text}</span> : <span className="block min-h-[28px] px-1.5 py-1">{dash}</span>;
  }
}
