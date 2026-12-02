"use client";
import { useState } from "react";
import { cn } from "../lib/utils";
import { PERIODS, type PeriodKey } from "../lib/periods";

export type PeriodToggleProps = {
  defaultPeriod?: PeriodKey;
  /** Called when the choice changes. Until figures exist this is UI state only. */
  onChange?: (period: PeriodKey) => void;
};

/** Finance period toggle: This week (Sat–Fri) / Month to date / Last month / Year to date. */
export function PeriodToggle({ defaultPeriod = "mtd", onChange }: PeriodToggleProps) {
  const [period, setPeriod] = useState<PeriodKey>(defaultPeriod);
  return (
    <div role="group" aria-label="Period" data-slot="period-toggle" className="inline-flex overflow-hidden rounded-control border border-border bg-card">
      {PERIODS.map((p) => (
        <button
          key={p.key}
          type="button"
          aria-pressed={period === p.key}
          onClick={() => {
            setPeriod(p.key);
            onChange?.(p.key);
          }}
          className={cn(
            "px-3 py-2 text-body",
            period === p.key ? "bg-primary font-semibold text-primary-foreground" : "text-foreground hover:bg-accent",
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}
