"use client";

import { useState } from "react";

export function QtyEntry({
  max,
  onConfirm,
  confirmLabel = "Confirm Quantity",
}: {
  max: number;
  onConfirm: (qty: number) => void;
  confirmLabel?: string;
}) {
  const [value, setValue] = useState(max);

  const clamp = (n: number) => Math.max(1, Math.min(max, n));

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={() => setValue((v) => clamp(v - 1))}
          disabled={value <= 1}
          className="flex size-14 items-center justify-center rounded-xl border border-gray-700 bg-gray-800/80 text-2xl font-bold text-white transition-all hover:bg-gray-700 active:scale-95 disabled:opacity-30"
          aria-label="Decrease quantity"
        >
          −
        </button>
        <input
          type="number"
          inputMode="numeric"
          value={value}
          onChange={(e) => {
            const n = parseInt(e.target.value, 10);
            setValue(Number.isFinite(n) ? clamp(n) : 1);
          }}
          className="h-14 w-28 rounded-xl border border-gray-700 bg-gray-950 text-center font-mono text-3xl font-bold text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
        />
        <button
          type="button"
          onClick={() => setValue((v) => clamp(v + 1))}
          disabled={value >= max}
          className="flex size-14 items-center justify-center rounded-xl border border-gray-700 bg-gray-800/80 text-2xl font-bold text-white transition-all hover:bg-gray-700 active:scale-95 disabled:opacity-30"
          aria-label="Increase quantity"
        >
          +
        </button>
      </div>
      <button
        type="button"
        onClick={() => setValue(max)}
        className="mx-auto block text-xs font-medium text-gray-400 underline-offset-2 hover:text-white hover:underline"
      >
        Use full quantity ({max})
      </button>
      <button
        type="button"
        onClick={() => onConfirm(value)}
        className="w-full rounded-xl bg-primary px-4 py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover"
      >
        {confirmLabel}
      </button>
    </div>
  );
}
