"use client";

import type { FloorFeedback } from "@/lib/floor/feedback";

/**
 * Visual half of useFloorFeedback (Sprint 6 §3.4). Success/warning are brief,
 * non-blocking flashes; error locks the screen until the worker acknowledges
 * it, since a missed error is far worse than an extra tap.
 */
export function FeedbackOverlay({ feedback }: { feedback: FloorFeedback }) {
  const { state, errorMessage, acknowledge } = feedback;

  if (state === "idle") return null;

  if (state === "error") {
    return (
      <div
        role="alertdialog"
        aria-live="assertive"
        className="fixed inset-0 z-50 flex items-center justify-center bg-red-950/90 p-6 backdrop-blur-sm animate-in fade-in duration-150"
      >
        <div className="w-full max-w-sm space-y-5 rounded-2xl border border-red-800 bg-gray-950 p-6 text-center shadow-2xl">
          <div className="mx-auto flex size-16 items-center justify-center rounded-2xl border border-red-800/60 bg-red-950/60 text-red-300">
            <svg className="size-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <p className="text-lg font-bold text-white">{errorMessage ?? "Something went wrong."}</p>
          <button
            type="button"
            autoFocus
            onClick={acknowledge}
            className="w-full rounded-xl bg-red-700 px-4 py-3.5 text-sm font-semibold text-white transition-all hover:bg-red-600"
          >
            Tap to Continue
          </button>
        </div>
      </div>
    );
  }

  const color = state === "success" ? "bg-emerald-500/10 ring-emerald-500/40" : "bg-amber-500/10 ring-amber-500/40";
  return (
    <div
      aria-live="polite"
      className={`pointer-events-none fixed inset-0 z-40 ring-8 ring-inset ${color} animate-in fade-in duration-100`}
    />
  );
}
