"use client";
// One cell of a Monday board (T-379; ported from the source's CellEditor). Without `onSave` every editor renders as its display and no control writes anything (a person who may not change the board, a locked
// page, a column Monday does not let the portal change). With `onSave` (T-382: only where the company's snapshot says editing is allowed AND unlocked) each editable type has the source's editor and calls
// `onSave` with the editor's OUTPUT (a label name, a list of person ids, a date, a timeline, a link, a boolean, a string; `null` clears), never a Monday value: the page builds an intent from it.
// Rule 9 (spec 13.3): every string is React text; a link only after the scheme check (http, https, mailto) with rel="noopener noreferrer" and target="_blank"; a colour only as #rrggbb; avatars are
// initials (no photo is ever requested, P-8). A people cell that holds a team is read-only (an edit would drop the team); a timeline is saved only with both ends or with neither; a link needs a url.
import { Check, ExternalLink, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@nichols/ui";
import { EDITABLE_TYPES, hasTeam, isEditableColumn, LOCKED_COLUMN_TITLE, TOO_LONG_TITLE, tooLongToEdit, type CellInput } from "@/lib/tasks-edit";
import { initials, isArchiveLabelOf, peopleIds, safeColor, safeHref, statusIndex, type MondayCell, type MondayColumn, type MondayUser } from "@/lib/tasks-view-model";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

type CellProps = {
  col: MondayColumn;
  cell?: MondayCell | undefined;
  users: readonly MondayUser[];
  /** Wider layout used in the item drawer */
  full?: boolean;
  /** T-382: absent = read-only. The editor's output; the page turns it into an intent. */
  onSave?: ((input: CellInput) => void) | undefined;
  /** The company's archive labels: never offered in the status picker. */
  archiveLabels?: readonly string[] | undefined;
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

/** The text of a task or item name. Click-to-edit (saved on Enter or blur; Escape puts it back) only with `onSave`; else plain text. */
export function InlineText({ value, onSave, multiline = false, placeholder = "—", className, label }: { value: string; onSave?: ((v: string) => void) | undefined; multiline?: boolean; placeholder?: string; className?: string; label?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the draft follows the shown value while nothing is being typed
    if (!editing) setDraft(value);
  }, [value, editing]);
  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);
  const base = cn("block min-h-[28px] w-full rounded px-1.5 py-1 text-left", multiline ? "whitespace-pre-wrap break-words" : "truncate", !value && "text-slate-400", className);
  if (!onSave) {
    return (
      <span className={base} title={value || undefined}>
        {value || placeholder}
      </span>
    );
  }
  const commit = () => {
    setEditing(false);
    if (draft !== value) onSave(draft);
  };
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)} aria-label={label} className={cn(base, "hover:bg-slate-100 hover:ring-1 hover:ring-slate-300")} title={value || undefined}>
        {value || placeholder}
      </button>
    );
  }
  const props = {
    ref,
    value: draft,
    "aria-label": label,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        setDraft(value);
        setEditing(false);
      }
      if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        commit();
      }
    },
    className: cn("w-full rounded border border-blue-400 px-1.5 py-1 text-sm outline-none ring-2 ring-blue-100", className),
  };
  return multiline ? <textarea rows={4} {...props} /> : <input {...props} />;
}

export default function CellEditor({ col, cell, users, full = false, onSave, archiveLabels = [] }: CellProps) {
  const text = cell?.text ?? "";
  const dash = <span className="text-slate-300">—</span>;
  const tooLong = tooLongToEdit(col, cell);
  // A column of an editable type whose id the server cannot take (not `[a-z0-9_]`): read-only with the lock and its reason, like the types Monday itself does not let us change.
  if (onSave && EDITABLE_TYPES.has(col.type) && !isEditableColumn(col)) {
    return (
      <span className="flex items-center gap-1" title={LOCKED_COLUMN_TITLE}>
        <span className="min-w-0 flex-1">
          <CellEditor col={col} cell={cell} users={users} full={full} archiveLabels={archiveLabels} />
        </span>
        <Lock className="h-3 w-3 flex-shrink-0 text-slate-400" aria-hidden />
      </span>
    );
  }
  if (onSave && isEditableColumn(col) && !tooLong && !(col.type === "people" && hasTeam(cell))) return <EditableCell col={col} cell={cell} users={users} full={full} onSave={onSave} archiveLabels={archiveLabels} />;
  const readOnlyTitle = col.type === "people" && hasTeam(cell) ? "This cell includes a team. Edit it in Monday." : onSave && tooLong ? TOO_LONG_TITLE : undefined;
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
      if (ids.length === 0) return text ? <span className="block min-h-[28px] truncate px-1.5 py-1" title={readOnlyTitle ?? text}>{text}</span> : <span className="block min-h-[28px] px-1.5 py-1">{dash}</span>;
      const assigned = ids.map((id) => users.find((u) => u.id === id));
      const names = text.split(", ");
      return (
        <span className="flex min-h-[28px] w-full items-center gap-1 px-1.5 py-1" title={readOnlyTitle}>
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
      return full ? <InlineText value={text} multiline /> : <span className={cn("block min-h-[28px] truncate px-1.5 py-1", !text && "text-slate-300")} title={readOnlyTitle ?? (text || undefined)}>{text || "—"}</span>;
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
      return text ? <span className="block min-h-[28px] truncate px-1.5 py-1 text-slate-700" title={readOnlyTitle ?? text}>{text}</span> : <span className="block min-h-[28px] px-1.5 py-1">{dash}</span>;
  }
}

/** The editors of the source, per column type (T-382). Each calls `onSave` once per change with the editor's output. */
function EditableCell({ col, cell, users, full, onSave, archiveLabels }: { col: MondayColumn; cell?: MondayCell | undefined; users: readonly MondayUser[]; full: boolean; onSave: (input: CellInput) => void; archiveLabels: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const text = cell?.text ?? "";
  const val = obj(cell?.value);
  switch (col.type) {
    case "status": {
      const current = statusIndex(cell);
      const label = col.labels?.find((l) => l.index === current);
      // The Archive label is never offered: archiving is its own action (spec 9.6).
      const choices = (col.labels ?? []).filter((l) => !isArchiveLabelOf(l.label, archiveLabels));
      return (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button type="button" aria-label={`Change ${col.title}`} className="w-full hover:opacity-90">
              <StatusPill label={label?.label ?? (current === null ? null : text || null)} color={label?.color} />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-52 space-y-1 p-2" align="start">
            {choices.map((l) => (
              <button
                key={l.index}
                type="button"
                onClick={() => {
                  setOpen(false);
                  if (l.index !== current) onSave(l.label);
                }}
                className="flex w-full items-center"
              >
                <StatusPill label={l.label} color={l.color} className={cn("py-1.5", l.index === current && "ring-2 ring-slate-400 ring-offset-1")} />
              </button>
            ))}
            {current !== null && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onSave(null);
                }}
                className="w-full py-1 text-xs text-slate-500 hover:text-slate-800"
              >
                Clear
              </button>
            )}
          </PopoverContent>
        </Popover>
      );
    }
    case "people": {
      const ids = peopleIds(cell);
      const assigned = ids.map((id) => users.find((u) => u.id === id));
      const names = text.split(", ");
      const toggle = (id: string) => onSave(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
      return (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button type="button" aria-label={`Change ${col.title}`} className="flex min-h-[28px] w-full items-center gap-1 rounded px-1.5 py-1 hover:bg-slate-100">
              {ids.length === 0 ? (
                <span className="text-slate-300">—</span>
              ) : (
                <>
                  <span className="flex -space-x-1.5">
                    {assigned.slice(0, 3).map((u, i) => (
                      <Avatar key={ids[i]} user={u} name={names[i]} />
                    ))}
                  </span>
                  {(full || ids.length === 1) && <span className="truncate text-sm">{text}</span>}
                </>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent className="max-h-72 w-64 overflow-y-auto p-1" align="start">
            {users.map((u) => (
              <button key={u.id} type="button" onClick={() => toggle(u.id)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-slate-100">
                <Avatar user={u} />
                <span className="flex-1 truncate">{u.name}</span>
                {ids.includes(u.id) && <Check className="h-4 w-4 text-blue-600" />}
              </button>
            ))}
          </PopoverContent>
        </Popover>
      );
    }
    case "date": {
      const date = typeof val.date === "string" ? val.date : "";
      return (
        <label className="relative block min-h-[28px] w-full cursor-pointer rounded px-1.5 py-1 hover:bg-slate-100">
          <span className={cn("whitespace-nowrap text-sm", !date && "text-slate-300")}>{date ? fmtDate(date) : "—"}</span>
          <input
            type="date"
            aria-label={col.title}
            value={date}
            onChange={(e) => onSave(e.target.value || null)}
            onClick={(e) => (e.target as HTMLInputElement).showPicker?.()}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
      );
    }
    case "timeline": {
      const from = typeof val.from === "string" ? val.from : "";
      const to = typeof val.to === "string" ? val.to : "";
      return <RangeEditor title={col.title} from={from} to={to} onSave={onSave} />;
    }
    case "long_text":
      return full ? (
        <InlineText value={text} onSave={onSave} multiline label={col.title} />
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button type="button" aria-label={`Edit ${col.title}`} className={cn("block min-h-[28px] w-full truncate rounded px-1.5 py-1 text-left hover:bg-slate-100", !text && "text-slate-300")} title={text || undefined}>
              {text || "—"}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-96 p-2" align="start">
            <LongTextForm
              initial={text}
              onSave={(v) => {
                setOpen(false);
                onSave(v);
              }}
            />
          </PopoverContent>
        </Popover>
      );
    case "link": {
      const url = typeof val.url === "string" ? val.url : "";
      const label = typeof val.text === "string" ? val.text : "";
      const href = safeHref(url);
      return (
        <div className="flex min-w-0 items-center gap-1">
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button type="button" aria-label={`Edit ${col.title}`} className={cn("min-h-[28px] min-w-0 flex-1 truncate rounded px-1.5 py-1 text-left hover:bg-slate-100", !url && "text-slate-300")}>
                {url ? label || url : "—"}
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-80 p-3" align="start">
              <LinkForm
                url={url}
                text={label}
                onSave={(v) => {
                  setOpen(false);
                  onSave(v);
                }}
              />
            </PopoverContent>
          </Popover>
          {href !== null && (
            <a href={href} target="_blank" rel="noopener noreferrer" className="flex-shrink-0 text-slate-400 hover:text-blue-600" title={href}>
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="sr-only">Open link</span>
            </a>
          )}
        </div>
      );
    }
    case "checkbox":
      return <input type="checkbox" aria-label={col.title} checked={!!val.checked} onChange={(e) => onSave(e.target.checked)} className="mx-1.5 h-4 w-4 cursor-pointer accent-blue-600" />;
    case "phone": {
      // Monday keeps a country with a phone number: the cell's own, else US (the portal's companies are American).
      const country = typeof val.countryShortName === "string" && /^[A-Z]{2}$/.test(val.countryShortName) ? val.countryShortName : "US";
      return <InlineText value={text} onSave={(v) => onSave(v.trim() === "" ? null : { phone: v.trim(), country })} label={col.title} />;
    }
    default:
      // text, numbers, email
      return <InlineText value={text} onSave={(v) => onSave(v)} label={col.title} />;
  }
}

function RangeEditor({ title, from, to, onSave }: { title: string; from: string; to: string; onSave: (v: CellInput) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ from, to });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the form starts from the shown value each time it opens
    if (open) setDraft({ from, to });
  }, [open, from, to]);
  // One end only would be a CLEAR in the writer (as in the source): Save waits until both ends are set (and in order) or both are empty.
  const both = draft.from !== "" && draft.to !== "";
  const neither = draft.from === "" && draft.to === "";
  const changed = draft.from !== from || draft.to !== to;
  const canSave = changed && ((both && draft.from <= draft.to) || neither);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Edit ${title}`} className={cn("block min-h-[28px] w-full truncate rounded px-1.5 py-1 text-left text-sm hover:bg-slate-100", !from && "text-slate-300")}>
          {from ? `${fmtDate(from)} – ${fmtDate(to)}` : "—"}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 space-y-2 p-3" align="start">
        <label className="block text-xs text-slate-500">
          Start
          <input type="date" value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} className="mt-0.5 w-full rounded border px-2 py-1 text-sm text-slate-900" />
        </label>
        <label className="block text-xs text-slate-500">
          End
          <input type="date" value={draft.to} min={draft.from} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} className="mt-0.5 w-full rounded border px-2 py-1 text-sm text-slate-900" />
        </label>
        {!both && !neither && <p className="text-xs text-slate-500">Set both dates, or clear both.</p>}
        <div className="flex justify-between pt-1">
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              if (from !== "" || to !== "") onSave(null);
            }}
            className="text-xs text-slate-500 hover:text-slate-800"
          >
            Clear
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={() => {
              setOpen(false);
              onSave(both ? { from: draft.from, to: draft.to } : null);
            }}
            className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white disabled:opacity-40"
          >
            Save
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function LongTextForm({ initial, onSave }: { initial: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <div className="space-y-2">
      <textarea autoFocus rows={6} aria-label="Text" value={draft} onChange={(e) => setDraft(e.target.value)} className="w-full rounded border px-2 py-1.5 text-sm outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100" />
      <div className="flex justify-end">
        <button type="button" onClick={() => onSave(draft)} disabled={draft === initial} className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white disabled:opacity-40">
          Save
        </button>
      </div>
    </div>
  );
}

function LinkForm({ url, text, onSave }: { url: string; text: string; onSave: (v: CellInput) => void }) {
  const [draft, setDraft] = useState({ url, text });
  return (
    <div className="space-y-2">
      <label className="block text-xs text-slate-500">
        URL
        <input autoFocus value={draft.url} onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))} placeholder="https://" className="mt-0.5 w-full rounded border px-2 py-1 text-sm text-slate-900" />
      </label>
      <label className="block text-xs text-slate-500">
        Text to display
        <input value={draft.text} onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))} className="mt-0.5 w-full rounded border px-2 py-1 text-sm text-slate-900" />
      </label>
      <div className="flex justify-between pt-1">
        <button type="button" onClick={() => onSave(null)} className="text-xs text-slate-500 hover:text-slate-800">
          Clear
        </button>
        {/* A link without a url would be a clear: Save needs one */}
        <button type="button" onClick={() => onSave({ url: draft.url.trim(), text: draft.text })} disabled={draft.url.trim() === ""} className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white disabled:opacity-40">
          Save
        </button>
      </div>
    </div>
  );
}
