"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, PackagePlus } from "lucide-react";
import { useScannerInput } from "@/lib/floor/scanner-input";
import { usePutawayFlow } from "./use-putaway-flow";
import { LocationCard } from "@/components/floor/location-card";
import { LpnChip } from "@/components/floor/lpn-chip";
import { FeedbackOverlay } from "@/components/floor/feedback-overlay";
import { InboundHelpTooltip } from "@/components/inbound-help-tooltip";

export function PutawayClient({ initialTaskId }: { initialTaskId?: string | null }) {
  const flow = usePutawayFlow(initialTaskId);
  const [manualInput, setManualInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useScannerInput({
    enabled: flow.step === "scan-location",
    onScan: (raw) => {
      setManualInput("");
      flow.scanLocation(raw);
    },
  });

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    const value = manualInput.trim();
    if (!value) return;
    setManualInput("");
    flow.scanLocation(value);
  };

  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <FeedbackOverlay feedback={flow.feedback} />

      <div className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/floor" className="text-gray-400 hover:text-white">
            <ArrowLeft className="size-5" />
          </Link>
          <h1 className="text-xl font-bold text-white">Put Away</h1>
        </div>
        {flow.pendingCount > 0 && (
          <span className="rounded-full border border-amber-800/70 bg-amber-950/70 px-2.5 py-1 text-xs font-semibold text-amber-200">
            {flow.pendingCount} queued
          </span>
        )}
      </div>

      {flow.notice && (
        <div className="mb-5 rounded-xl border border-amber-800/70 bg-amber-950/70 p-4 text-sm text-amber-200">{flow.notice}</div>
      )}

      {flow.step === "list" && (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">Pending putaway tasks at this facility.</p>
          {flow.tasks === null && <p className="text-sm text-gray-500">Loading…</p>}
          {flow.tasks?.length === 0 && <p className="text-sm text-gray-500">Nothing waiting to be put away.</p>}
          {flow.tasks?.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => flow.selectTask(t)}
              className="flex w-full items-center justify-between rounded-xl border border-gray-800 bg-gray-900 p-4 text-left transition-all hover:border-purple-500/60 hover:bg-gray-800 active:scale-95"
            >
              <div className="min-w-0">
                <p className="truncate font-mono text-sm font-bold text-white">{t.sku_code}</p>
                <p className="truncate text-xs text-gray-400">{t.sku_name}</p>
                <p className="mt-1 text-xs text-gray-500">
                  Qty {t.quantity} · from {t.from_location_code}
                  {t.lot_number ? ` · Lot ${t.lot_number}` : ""}
                </p>
              </div>
              {t.lpn && <LpnChip lpn={t.lpn} />}
            </button>
          ))}
        </div>
      )}

      {flow.step === "suggest" && flow.selectedTask && (
        <div className="space-y-5">
          <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
            <p className="font-mono text-sm font-bold text-white">{flow.selectedTask.sku_code}</p>
            <p className="text-xs text-gray-400">{flow.selectedTask.sku_name}</p>
            <p className="mt-1 text-xs text-gray-500">Qty {flow.selectedTask.quantity}</p>
            {flow.selectedTask.lpn && <div className="mt-2"><LpnChip lpn={flow.selectedTask.lpn} /></div>}
          </div>

          {flow.suggestedCode ? (
            <>
              <div className="flex items-center justify-center gap-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
                <span>Suggested Location</span>
                <InboundHelpTooltip guideKey="putaway_suggestion" />
              </div>
              <LocationCard data={{ code: flow.suggestedCode }} label="Suggested" />
              <p className="text-center text-xs text-gray-500">{flow.suggestionReason}</p>
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={flow.acceptSuggestion}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover"
                >
                  <PackagePlus className="size-4" /> Confirm — Scan to Verify, or Tap to Accept
                </button>
                <button
                  type="button"
                  onClick={flow.chooseDifferentLocation}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 text-sm font-medium text-gray-300 transition-all hover:bg-gray-700 hover:text-white"
                >
                  Scan a Different Location
                  <InboundHelpTooltip guideKey="putaway_scan_different" />
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="rounded-xl border border-amber-800/70 bg-amber-950/70 p-4 text-sm text-amber-200">{flow.suggestionReason}</p>
              <button
                type="button"
                onClick={flow.chooseDifferentLocation}
                className="w-full rounded-xl bg-primary px-4 py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover"
              >
                Scan a Location
              </button>
            </>
          )}
        </div>
      )}

      {flow.step === "scan-location" && (
        <div className="space-y-4 rounded-2xl border border-gray-800 bg-gray-900 p-5 text-center">
          <div className="mx-auto flex size-14 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-500/10 text-purple-400">
            <PackagePlus className="size-7" />
          </div>
          <div>
            <p className="text-lg font-bold text-white">Scan Destination</p>
            <p className="mt-1 text-sm text-gray-400">Scan the location you&apos;re putting this away into.</p>
          </div>
          <form onSubmit={submitManual}>
            <input
              ref={inputRef}
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              autoFocus
              autoComplete="off"
              placeholder="Scan or type code"
              className="w-full rounded-xl border border-gray-700 bg-gray-950 py-3.5 text-center font-mono text-sm tracking-wide text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
          </form>
        </div>
      )}

      {flow.step === "submitting" && <p className="text-sm text-gray-400">Recording putaway…</p>}

      {flow.step === "done" && (
        <div className="space-y-5 text-center">
          <p className="text-lg font-bold text-white">Put Away Complete</p>
          <button
            type="button"
            onClick={flow.next}
            className="w-full rounded-xl bg-primary px-4 py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover"
          >
            Next Task
          </button>
        </div>
      )}
    </div>
  );
}
