"use client";

import Link from "next/link";
import type { ReactNode } from "react";

export function TaskTile({
  href,
  icon,
  label,
  disabled,
  disabledHint,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  disabledHint?: string;
}) {
  const body = (
    <div
      className={`flex h-28 flex-col items-center justify-center gap-2 rounded-2xl border p-4 text-center transition-all ${
        disabled
          ? "cursor-not-allowed border-gray-800/70 bg-gray-900/40 text-gray-600"
          : "border-gray-800 bg-gray-900 text-white hover:border-purple-500/60 hover:bg-gray-800 active:scale-95"
      }`}
    >
      <div className={disabled ? "text-gray-600" : "text-purple-400"}>{icon}</div>
      <span className="text-sm font-semibold leading-tight">{label}</span>
      {disabled && disabledHint && <span className="text-[10px] uppercase tracking-wide text-gray-600">{disabledHint}</span>}
    </div>
  );

  if (disabled) {
    return <div aria-disabled="true">{body}</div>;
  }
  return <Link href={href}>{body}</Link>;
}
