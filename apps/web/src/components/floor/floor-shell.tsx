"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import type { FloorWorkerSession } from "@/app/floor-login/actions";
import { acknowledgeMonitoringNotice, type FloorStation } from "@/app/floor/actions";
import { StationHeader } from "./station-header";

export function FloorShell({
  session,
  station,
  children,
}: {
  session: FloorWorkerSession;
  station: FloorStation | null;
  children: ReactNode;
}) {
  const [notice, setNotice] = useState(station?.active_notice ?? null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    // The floor UI is always dark, but design-system components like
    // SearchableSelect (portaled to document.body) key their colors off the
    // `.dark` ancestor class next-themes puts on <html>. Force it while a
    // floor route is mounted, without touching the user's saved dashboard
    // theme preference, and restore whatever was there on unmount.
    const root = document.documentElement;
    const hadDark = root.classList.contains("dark");
    root.classList.add("dark");
    return () => {
      if (!hadDark) root.classList.remove("dark");
    };
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100">
      <StationHeader session={session} station={station} />
      <main className="flex-1">{children}</main>

      {notice && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-950/95 p-6 backdrop-blur-sm">
          <div className="w-full max-w-md space-y-5 rounded-2xl border border-gray-800 bg-gray-900 p-6 shadow-2xl">
            <div>
              <span className="rounded-full border border-amber-800/70 bg-amber-950/70 px-2.5 py-1 text-xs font-semibold text-amber-200">
                Notice v{notice.version}
              </span>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-gray-200">{notice.body}</p>
            </div>
            <button
              type="button"
              disabled={isPending}
              onClick={() =>
                startTransition(async () => {
                  const res = await acknowledgeMonitoringNotice(notice.id);
                  if (res.ok) setNotice(null);
                })
              }
              className="w-full rounded-xl bg-primary px-4 py-3.5 text-sm font-semibold text-primary-foreground transition-all hover:bg-primary-hover disabled:opacity-50"
            >
              {isPending ? "Acknowledging…" : "I Acknowledge — Continue"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
