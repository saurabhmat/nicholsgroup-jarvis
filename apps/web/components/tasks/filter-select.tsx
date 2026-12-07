"use client";
// The filter dropdown of the Tasks page (T-379; ported from the source's FilterSelect, no change in behaviour): "Label: Value" when set, a list of choices, a search box when `searchable`, a clear
// button. Option labels are Monday text, drawn as text; an option colour is drawn only as #rrggbb.
import { Check, ChevronDown, Search, X } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { cn } from "@nichols/ui";
import { safeColor } from "@/lib/tasks-view-model";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

export interface FilterOption {
  value: string;
  label: string;
  /** Coloured dot, e.g. a Monday status colour */
  color?: string | undefined;
  /** Small text under the label */
  hint?: string | undefined;
  /** Leading element such as an avatar */
  leading?: ReactNode;
}

interface FilterSelectProps {
  label: string;
  icon: ComponentType<{ className?: string }>;
  value: string;
  onChange: (value: string) => void;
  options: FilterOption[];
  /** Text for the "no filter" choice, e.g. "All companies" */
  allLabel: string;
  searchable?: boolean;
}

export default function FilterSelect({ label, icon: Icon, value, onChange, options, allLabel, searchable }: FilterSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = options.find((o) => o.value === value);
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setQuery("");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "group inline-flex h-9 items-center gap-2 rounded-lg border pl-3 pr-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-200",
            selected ? "border-blue-300 bg-blue-50 text-blue-900 shadow-sm hover:bg-blue-100/70" : "border-slate-300 bg-white font-medium text-slate-700 shadow-sm hover:border-slate-400 hover:bg-slate-50",
            open && !selected && "border-slate-400 bg-slate-50",
          )}
        >
          <Icon className={cn("h-4 w-4 flex-shrink-0", selected ? "text-blue-600" : "text-slate-500")} />
          {selected ? (
            <span className="flex max-w-[180px] items-center gap-1.5">
              <span className="text-blue-600/80">{label}:</span>
              {selected.color && <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: safeColor(selected.color) }} />}
              <span className="truncate font-medium">{selected.label}</span>
            </span>
          ) : (
            <span>{label}</span>
          )}
          {selected ? (
            <span
              role="button"
              aria-label={`Clear ${label}`}
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
              }}
              className="rounded p-0.5 text-blue-500 hover:bg-blue-200/60"
            >
              <X className="h-3.5 w-3.5" />
            </span>
          ) : (
            <ChevronDown className={cn("h-4 w-4 text-slate-500 transition-transform", open && "rotate-180")} />
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-64 overflow-hidden rounded-xl border-slate-200 p-0 shadow-lg">
        <div className="px-3 pb-1.5 pt-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{label}</div>
        {searchable && (
          <div className="px-2 pb-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${label.toLowerCase()}…`}
                aria-label={`Search ${label.toLowerCase()}`}
                className="h-8 w-full rounded-md border border-slate-200 pl-8 pr-2 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </div>
        )}
        <div className="max-h-72 overflow-y-auto border-t border-slate-100 p-1">
          {!q && <Row active={!value} onClick={() => pick("")} label={allLabel} muted />}
          {shown.map((o) => (
            <Row key={o.value} active={o.value === value} onClick={() => pick(o.value)} label={o.label} color={o.color} hint={o.hint} leading={o.leading} />
          ))}
          {shown.length === 0 && <p className="px-3 py-4 text-center text-sm text-slate-400">No matches</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Row({ active, onClick, label, color, hint, leading, muted }: { active: boolean; onClick: () => void; label: string; color?: string | undefined; hint?: string | undefined; leading?: ReactNode; muted?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cn("flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors", active ? "bg-blue-50 text-blue-800" : "text-slate-700 hover:bg-slate-50")}>
      {leading}
      {color && <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ backgroundColor: safeColor(color) }} />}
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate", muted && !active && "text-slate-500", active && "font-medium")}>{label}</span>
        {hint && <span className="block truncate text-xs text-slate-400">{hint}</span>}
      </span>
      {active && <Check className="h-4 w-4 flex-shrink-0 text-blue-600" />}
    </button>
  );
}
