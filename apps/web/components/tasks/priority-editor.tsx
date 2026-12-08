"use client";
// The project ranking of the Tasks page (ported from the source's PriorityEditor, T-380): the rank badge, the rank select of a project row, the clickable rank menu of the board header and the
// "Set priorities" editor (drag, jump to a position, move up and down, remove, add, Save, Cancel). Ranks belong to ONE company (rule 1): every control here works on the ranking of one company, as a list
// of that company's board ids in rank order, and saves through `onSave(order)`; the caller sends it to that company's own route. A person who may not rank gets no control at all (the callers render only
// the badge). Project names are Monday text: drawn as text. Dragging is pointer-based (mouse, trackpad, touch); the buttons and the select do the same without a pointer.
import { ArrowDown, ArrowUp, Check, ChevronsUp, GripVertical, ListOrdered, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@nichols/ui";
import { MAX_RANKED } from "@/lib/tasks-portal-limits";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

/** Move (or add) a board to a 0-based position in the ranking; `pos` null removes it. */
export function placeAt(order: string[], id: string, pos: number | null): string[] {
  const rest = order.filter((x) => x !== id);
  if (pos === null) return rest;
  const at = Math.max(0, Math.min(pos, rest.length));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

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

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/**
 * Priority dropdown for one project: "No priority" or any position #1…#n, with the current rank selected. Saves straight away. Stops clicks reaching a clickable parent.
 * `order` is the company's ranking (board ids, rank order).
 */
export function RankSelect({ boardId, name, order, onSave }: { boardId: string; name: string; order: readonly string[]; onSave: (order: string[]) => void }) {
  const current = order.indexOf(boardId);
  const slots = current === -1 ? order.length + 1 : order.length;
  return (
    <select
      value={current === -1 ? "" : String(current)}
      onChange={(e) => {
        const next = placeAt([...order], boardId, e.target.value === "" ? null : Number(e.target.value));
        if (next.join() !== order.join()) onSave(next);
      }}
      onClick={stop}
      onKeyDown={stop}
      aria-label={`Priority for ${name}`}
      title={`Priority for ${name}`}
      className={cn(
        "h-7 w-full cursor-pointer rounded-md border pl-2 pr-6 text-xs font-semibold tabular-nums outline-none focus:ring-2 focus:ring-blue-200",
        current === 0 ? "border-amber-300 bg-amber-50 text-amber-900" : current > 0 ? "border-indigo-200 bg-indigo-50 text-indigo-700" : "border-slate-300 bg-white font-normal text-slate-500",
      )}
    >
      <option value="">No priority</option>
      {Array.from({ length: slots }, (_, i) => (
        <option key={i} value={i}>
          #{i + 1}
        </option>
      ))}
    </select>
  );
}

/** Clickable rank badge: pick any position for one project, or take it off the list. Saves straight away. Stops clicks reaching a clickable parent. */
export function RankMenu({ boardId, name, order, onSave, code, size = "sm" }: { boardId: string; name: string; order: readonly string[]; onSave: (order: string[]) => void; code?: string | undefined; size?: "sm" | "md" }) {
  const [open, setOpen] = useState(false);
  const current = order.indexOf(boardId);
  const slots = current === -1 ? order.length + 1 : order.length;
  const choose = (pos: number | null) => {
    setOpen(false);
    const next = placeAt([...order], boardId, pos);
    if (next.join() !== order.join()) onSave(next);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={stop}
          onKeyDown={stop}
          title="Change project priority"
          className={cn(
            "inline-flex items-center rounded-md transition hover:ring-2 hover:ring-blue-200",
            current === -1 && "gap-1 border border-dashed border-slate-300 px-1.5 text-slate-400 hover:text-slate-600",
            current === -1 && (size === "md" ? "h-6 text-xs" : "h-5 text-[11px]"),
          )}
        >
          {current === -1 ? (
            <>
              <Plus className="h-3 w-3" /> Priority
            </>
          ) : (
            <RankBadge rank={current + 1} code={code} className={size === "md" ? "h-6 px-2 text-xs" : undefined} />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 rounded-xl border-slate-200 p-0 shadow-lg" onClick={stop}>
        <div className="px-3 pb-2 pt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Priority for</p>
          <p className="truncate text-sm font-semibold text-slate-900">{name}</p>
        </div>
        <div className="grid grid-cols-5 gap-1.5 px-3 pb-3">
          {Array.from({ length: slots }, (_, i) => (
            <button
              key={i}
              type="button"
              onClick={() => choose(i)}
              className={cn("h-8 rounded-lg border text-sm font-semibold tabular-nums transition", i === current ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 text-slate-700 hover:border-blue-300 hover:bg-blue-50")}
            >
              #{i + 1}
            </button>
          ))}
        </div>
        {current !== -1 && (
          <button type="button" onClick={() => choose(null)} className="flex w-full items-center gap-2 border-t border-slate-100 px-3 py-2.5 text-sm text-rose-600 hover:bg-rose-50">
            <X className="h-3.5 w-3.5" /> Remove from priorities
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}

export type EditorProject = { laneId: string; id: string; name: string; company: string };

/**
 * Full editor: drag to reorder, jump to a position, add or remove projects. It ranks ONE company's projects at a time: `lanes` are the companies the person may rank that have projects on the
 * dashboard (a toggle shows when there is more than one); `ranking(laneId)` is that company's ranking now; `held(laneId)` the boards the page holds now; `onSave(laneId, order, known)` sends the order to
 * that company's own route with the boards the page held WHEN THE ORDER WAS LOADED (a board that became readable while the editor was open is not in the order and must not lose its saved rank).
 */
export default function PriorityEditor({
  lanes,
  projects,
  ranking,
  held,
  onSave,
}: {
  lanes: readonly { code: string; name: string }[];
  projects: readonly EditorProject[];
  ranking: (laneId: string) => string[];
  held: (laneId: string) => string[];
  onSave: (laneId: string, order: string[], known: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  // One state object: the company the order was loaded FOR, its name (for the line when it stops being rankable), the order, and the boards the page held at that moment. They change together, so an
  // order is never posted to another company, and never with a list of boards the person had not been shown when the order was made.
  const [edit, setEdit] = useState<{ lane: string; name: string; order: string[]; known: string[] }>({ lane: lanes[0]?.code ?? "", name: lanes[0]?.name ?? "", order: [], known: [] });
  const { lane: laneCode, order } = edit;
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  // The chosen company can stop being rankable while the popover is open (the page keeps reading): the editor then stays on it (never changes company by itself), shows nothing to order and cannot save.
  const rankable = lanes.some((l) => l.code === laneCode);
  const mine = rankable ? projects.filter((p) => p.laneId === laneCode) : [];
  const saved = rankable ? ranking(laneCode).filter((id) => mine.some((p) => p.id === id)) : [];
  const saving = useRef(false);
  const load = (l: { code: string; name: string }) =>
    setEdit({ lane: l.code, name: l.name, order: ranking(l.code).filter((id) => projects.some((p) => p.laneId === l.code && p.id === id)), known: held(l.code) });
  const start = (o: boolean) => {
    if (o) {
      saving.current = false;
      const first = lanes[0];
      const current = lanes.find((l) => l.code === laneCode);
      const l = current ?? first; // a fresh open of a company that is no longer rankable starts on the first rankable one; the order is loaded for it
      if (l) load(l);
    }
    setOpen(o);
  };
  const pickLane = (code: string) => {
    const l = lanes.find((x) => x.code === code);
    if (l) load(l);
  };
  const setOrder = (fn: string[] | ((o: string[]) => string[])) => setEdit((e) => ({ ...e, order: typeof fn === "function" ? fn(e.order) : fn }));

  // The order was copied when the popover opened and the page keeps reading: what is shown, counted and saved is that order cut down to the projects that are still this company's rankable projects.
  const shown = order.filter((id) => mine.some((p) => p.id === id));
  /** Changes the list that is shown (never the stale ids that `order` may still hold). */
  const commit = (fn: (o: string[]) => string[]) => setOrder((o) => fn(o.filter((id) => mine.some((p) => p.id === id))));
  const others = mine.filter((p) => !shown.includes(p.id));
  const changed = shown.join() !== saved.join();

  // Pointer-based dragging (works with mouse, trackpad and touch): press a grip, move, release
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const dropRef = useRef<number | null>(null);

  useEffect(() => {
    if (!dragId) return undefined;
    const move = (e: PointerEvent) => {
      const list = listRef.current?.getBoundingClientRect();
      let at: number | null = null;
      if (list && e.clientY >= list.top - 24 && e.clientY <= list.bottom + 24) {
        // Slot = number of rows whose midpoint is above the pointer
        at = rowRefs.current.slice(0, shown.length).filter((r) => {
          const b = r?.getBoundingClientRect();
          return b && e.clientY > b.top + b.height / 2;
        }).length;
      }
      dropRef.current = at;
      setDropAt(at);
    };
    const up = () => {
      const at = dropRef.current;
      if (at !== null) {
        // Dropping below its own slot shifts everything up by one
        const from = shown.indexOf(dragId);
        setOrder(placeAt(shown, dragId, from !== -1 && from < at ? at - 1 : at));
      }
      dropRef.current = null;
      setDragId(null);
      setDropAt(null);
    };
    // A touch that the browser takes over for scrolling ends with `pointercancel`, not `pointerup`: it must end the drag as well, else the list stays in drag mode.
    const cancel = () => {
      dropRef.current = null;
      setDragId(null);
      setDropAt(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("pointercancel", cancel, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [dragId, shown]);

  const grab = (id: string) => (e: React.PointerEvent) => {
    e.preventDefault();
    setDragId(id);
  };

  if (lanes.length === 0) return null;
  return (
    <Popover open={open} onOpenChange={start}>
      <PopoverTrigger asChild>
        <button className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 shadow-sm hover:border-slate-400 hover:bg-slate-50">
          <ListOrdered className="h-3.5 w-3.5" /> Set priorities
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[400px] overflow-hidden rounded-xl border-slate-200 p-0 shadow-xl">
        <div className="flex items-start justify-between gap-3 px-4 pb-2 pt-3.5">
          <div>
            <p className="text-sm font-semibold text-slate-900">Project priorities</p>
            <p className="mt-0.5 text-xs text-slate-500">Drag to reorder, or pick a position from the # menu.</p>
          </div>
          {shown.length > 0 && (
            <button onClick={() => setOrder([])} className="whitespace-nowrap pt-0.5 text-xs text-slate-400 hover:text-rose-600">
              Clear all
            </button>
          )}
        </div>

        {lanes.length > 1 && (
          <div role="group" aria-label="Company" className="flex flex-wrap gap-1 px-4 pb-2">
            {lanes.map((l) => (
              <button
                key={l.code}
                type="button"
                aria-pressed={l.code === laneCode}
                onClick={() => pickLane(l.code)}
                className={cn("h-7 rounded-md border px-2.5 text-xs font-medium", l.code === laneCode ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50")}
              >
                {l.name}
              </button>
            ))}
          </div>
        )}

        <div ref={listRef} className={cn("max-h-[340px] space-y-1 overflow-y-auto px-2 pb-2", dragId && "select-none")}>
          {shown.length === 0 && <p className={cn("mx-1 rounded-lg border-2 border-dashed px-2 py-5 text-center text-sm", dragId ? "border-blue-300 bg-blue-50/50 text-blue-600" : "border-slate-200 text-slate-400")}>Drag a project here, or add one below</p>}
          {shown.map((id, i) => {
            const p = mine.find((x) => x.id === id);
            if (!p) return null;
            return (
              <div key={id} className="relative">
                {dropAt === i && dragId && <div className="absolute -top-1 left-2 right-2 h-0.5 rounded bg-blue-500" />}
                <div
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  className={cn("flex items-center gap-2 rounded-lg border bg-white py-1.5 pl-1 pr-1.5", dragId === id ? "border-dashed border-slate-300 opacity-40" : "border-slate-200 hover:border-slate-300")}
                >
                  <span onPointerDown={grab(id)} className="cursor-grab touch-none rounded p-0.5 hover:bg-slate-100 active:cursor-grabbing" title="Drag to reorder">
                    <GripVertical className="h-4 w-4 text-slate-400" />
                  </span>
                  <select
                    value={i}
                    onChange={(e) => commit((o) => placeAt(o, id, Number(e.target.value)))}
                    title="Move to position"
                    aria-label={`Position of ${p.name}`}
                    className={cn("h-6 cursor-pointer rounded-md border-0 pl-1.5 pr-0.5 text-[11px] font-bold tabular-nums outline-none", i === 0 ? "bg-amber-400 text-amber-950" : "bg-indigo-100 text-indigo-700")}
                  >
                    {shown.map((_, n) => (
                      <option key={n} value={n}>
                        #{n + 1}
                      </option>
                    ))}
                  </select>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-800">{p.name}</p>
                    <p className="truncate text-[11px] text-slate-400">{p.company}</p>
                  </div>
                  <IconBtn title="Move to top" disabled={i === 0} onClick={() => commit((o) => placeAt(o, id, 0))}>
                    <ChevronsUp className="h-3.5 w-3.5" />
                  </IconBtn>
                  <IconBtn title="Move up" disabled={i === 0} onClick={() => commit((o) => placeAt(o, id, i - 1))}>
                    <ArrowUp className="h-3.5 w-3.5" />
                  </IconBtn>
                  <IconBtn title="Move down" disabled={i === shown.length - 1} onClick={() => commit((o) => placeAt(o, id, i + 1))}>
                    <ArrowDown className="h-3.5 w-3.5" />
                  </IconBtn>
                  <IconBtn title="Remove from priorities" danger onClick={() => commit((o) => o.filter((x) => x !== id))}>
                    <X className="h-3.5 w-3.5" />
                  </IconBtn>
                </div>
                {dropAt === shown.length && i === shown.length - 1 && dragId && <div className="absolute -bottom-1 left-2 right-2 h-0.5 rounded bg-blue-500" />}
              </div>
            );
          })}
        </div>

        {others.length > 0 && (
          <div className="border-t border-slate-100 px-2 py-2">
            <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Other projects · drag up or click to add</p>
            {others.map((p) => (
              <div key={p.id} onClick={() => commit((o) => (o.length >= MAX_RANKED ? o : [...o, p.id]))} className={cn("flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50", dragId === p.id && "opacity-40")}>
                <span onPointerDown={grab(p.id)} onClick={(e) => e.stopPropagation()} className="cursor-grab touch-none rounded p-0.5 hover:bg-slate-100 active:cursor-grabbing" title="Drag into the list">
                  <GripVertical className="h-4 w-4 text-slate-400" />
                </span>
                <Plus className="h-3.5 w-3.5 text-slate-400" />
                <span className="min-w-0 flex-1 truncate text-sm text-slate-700">{p.name}</span>
                <span className="truncate text-[11px] text-slate-400">{p.company}</span>
              </div>
            ))}
          </div>
        )}

        {!rankable && (
          <p role="status" className="px-4 pb-3 text-sm text-amber-700">
            Priorities for {edit.name} cannot be changed right now.
          </p>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3 py-2.5">
          <span className="text-xs text-slate-400">{changed ? "Unsaved changes" : ""}</span>
          <div className="flex gap-2">
            <button onClick={() => setOpen(false)} className="h-8 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100">
              Cancel
            </button>
            <button
              onClick={() => {
                if (saving.current || !rankable) return; // a double click sends one request; a company that is not rankable now sends none
                saving.current = true;
                onSave(laneCode, shown, edit.known);
                setOpen(false);
              }}
              disabled={!changed || !rankable}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" /> Save
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function IconBtn({ title, onClick, disabled, danger, children }: { title: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className={cn("rounded p-1 text-slate-400 disabled:pointer-events-none disabled:opacity-25", danger ? "hover:bg-rose-50 hover:text-rose-600" : "hover:bg-slate-100 hover:text-slate-800")}
    >
      {children}
    </button>
  );
}
