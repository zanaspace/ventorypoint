"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Inbox } from "lucide-react";
import { useScannerInput } from "@/lib/floor/scanner-input";
import { useReceiveFlow } from "./use-receive-flow";
import { floorListOpenAsns, type OpenAsn } from "@/app/floor/actions";
import { ProductCard } from "@/components/floor/product-card";
import { LpnChip } from "@/components/floor/lpn-chip";
import { FeedbackOverlay } from "@/components/floor/feedback-overlay";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { InboundHelpTooltip } from "@/components/inbound-help-tooltip";

const CONTAINER_TYPES: Array<{ value: "" | "pallet" | "case" | "tote" | "cart"; label: string }> = [
  { value: "", label: "No container (loose into location)" },
  { value: "pallet", label: "New pallet LPN" },
  { value: "case", label: "New case LPN" },
  { value: "tote", label: "New tote LPN" },
  { value: "cart", label: "New cart LPN" },
];

export function ReceiveClient() {
  const flow = useReceiveFlow();
  const [manualInput, setManualInput] = useState("");
  const [asns, setAsns] = useState<OpenAsn[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (flow.step !== "start") return;
    let cancelled = false;
    floorListOpenAsns().then((res) => {
      if (!cancelled && res.ok) setAsns(res.data);
    });
    return () => {
      cancelled = true;
    };
  }, [flow.step]);

  const scanEnabled = flow.step === "scan-sku" || flow.step === "scan-serials" || flow.step === "scan-location";

  useScannerInput({
    enabled: scanEnabled,
    onScan: (raw) => {
      setManualInput("");
      if (flow.step === "scan-sku") flow.scanSku(raw);
      else if (flow.step === "scan-serials") flow.scanSerial(raw);
      else if (flow.step === "scan-location") flow.scanLocation(raw);
    },
  });

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    const value = manualInput.trim();
    if (!value) return;
    setManualInput("");
    if (flow.step === "scan-sku") flow.scanSku(value);
    else if (flow.step === "scan-serials") flow.scanSerial(value);
    else if (flow.step === "scan-location") flow.scanLocation(value);
  };

  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <FeedbackOverlay feedback={flow.feedback} />

      <div className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/floor" className="text-gray-400 hover:text-white">
            <ArrowLeft className="size-5" />
          </Link>
          <h1 className="text-xl font-bold text-white">Receive</h1>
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

      {flow.step === "start" && (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">Pick an ASN to receive against, or start an unplanned receipt.</p>
          {asns === null && <p className="text-sm text-gray-500">Loading ASNs…</p>}
          {asns?.length === 0 && <p className="text-sm text-gray-500">No ASNs checked in at this facility yet.</p>}
          {asns?.map((asn) => (
            <button
              key={asn.id}
              type="button"
              onClick={() => flow.startReceipt(asn.id)}
              className="flex w-full items-center justify-between rounded-xl border border-gray-800 bg-gray-900 p-4 text-left transition-all hover:border-purple-500/60 hover:bg-gray-800 active:scale-95"
            >
              <div>
                <p className="font-mono text-sm font-bold text-white">{asn.reference_number}</p>
                <p className="text-xs text-gray-400">{asn.client_name} · {asn.line_count} line{asn.line_count === 1 ? "" : "s"}</p>
              </div>
              <span className="rounded-full border border-gray-700 bg-gray-950 px-2 py-0.5 text-[10px] uppercase tracking-wide text-gray-400">
                {asn.status}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => flow.startReceipt(null)}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gray-700 bg-gray-900/50 p-4 text-sm font-semibold text-gray-300 transition-all hover:border-purple-500/60 hover:text-white"
          >
            <Inbox className="size-4" /> Start Unplanned Receipt
            <InboundHelpTooltip guideKey="start_unplanned_receipt" />
          </button>
        </div>
      )}

      {flow.step === "scan-sku" && (
        <StepPrompt
          title="Scan Item"
          hint="Scan the SKU barcode or GS1 label of the item you're receiving."
          value={manualInput}
          onChange={setManualInput}
          onSubmit={submitManual}
          inputRef={inputRef}
        />
      )}

      {flow.step === "details" && flow.sku && (
        <div className="space-y-5">
          <ProductCard data={{ skuCode: flow.sku.sku_code, skuName: flow.sku.sku_name, clientName: flow.sku.client_name, trackingClass: flow.sku.tracking_class }} />

          <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-900 p-4">
            <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 inline-flex items-center gap-1">
              <span>Quantity ({flow.sku.uom_name})</span>
              <InboundHelpTooltip guideKey="receive_quantity" />
            </label>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={flow.quantity}
              onChange={(e) => flow.setQuantity(Math.max(1, parseInt(e.target.value, 10) || 1))}
              className="w-full rounded-xl border border-gray-700 bg-gray-950 px-3 py-3 text-center font-mono text-2xl font-bold text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
            {flow.sku.conversion_factor > 1 && (
              <p className="text-xs text-gray-500">= {flow.quantity * flow.sku.conversion_factor} each</p>
            )}

            {flow.needsLot && (
              <>
                <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 inline-flex items-center gap-1">
                  <span>Lot Number</span>
                  <InboundHelpTooltip guideKey="receive_lot" />
                </label>
                <input
                  type="text"
                  value={flow.lotNumber}
                  onChange={(e) => flow.setLotNumber(e.target.value)}
                  className="w-full rounded-xl border border-gray-700 bg-gray-950 px-3 py-2.5 font-mono text-sm text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
                {flow.sku.expiry_required && (
                  <>
                    <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 inline-flex items-center gap-1">
                      <span>Expiry Date</span>
                      <InboundHelpTooltip guideKey="receive_expiry" />
                    </label>
                    <input
                      type="date"
                      value={flow.expiryDate}
                      onChange={(e) => flow.setExpiryDate(e.target.value)}
                      className="w-full rounded-xl border border-gray-700 bg-gray-950 px-3 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                    />
                  </>
                )}
              </>
            )}

            <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 inline-flex items-center gap-1">
              <span>Container</span>
              <InboundHelpTooltip guideKey="receive_container" />
            </label>
            <SearchableSelect
              value={flow.containerType}
              onChange={(val) => flow.setContainerType(val as typeof flow.containerType)}
              options={CONTAINER_TYPES.map((c) => ({ value: c.value, label: c.label }))}
              searchable={false}
            />
          </div>

          <button
            type="button"
            onClick={flow.confirmDetails}
            className="w-full rounded-xl bg-primary px-4 py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover"
          >
            Continue
          </button>
        </div>
      )}

      {flow.step === "scan-serials" && flow.sku && (
        <div className="space-y-5">
          <ProductCard data={{ skuCode: flow.sku.sku_code, skuName: flow.sku.sku_name }} />
          <p className="flex items-center justify-center gap-1 text-center text-sm text-gray-400">
            Scan serial <span className="font-mono font-bold text-white">{flow.serials.length + 1}</span> of{" "}
            <span className="font-mono font-bold text-white">{flow.quantity}</span>
            <InboundHelpTooltip guideKey="receive_serial" />
          </p>
          <StepPrompt
            title="Scan Serial"
            hint="Scan each unit's serial number one at a time."
            value={manualInput}
            onChange={setManualInput}
            onSubmit={submitManual}
            inputRef={inputRef}
          />
          {flow.serials.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {flow.serials.map((s) => (
                  <span key={s} className="rounded-lg border border-gray-700 bg-gray-950 px-2 py-1 font-mono text-xs text-gray-300">{s}</span>
                ))}
              </div>
              <button type="button" onClick={flow.undoLastSerial} className="text-xs font-medium text-gray-400 underline-offset-2 hover:text-white hover:underline">
                Undo last scan
              </button>
            </div>
          )}
        </div>
      )}

      {flow.step === "scan-location" && (
        <StepPrompt
          title="Scan Dock Location"
          hint="Scan the dock or staging location you're receiving into."
          value={manualInput}
          onChange={setManualInput}
          onSubmit={submitManual}
          inputRef={inputRef}
        />
      )}

      {flow.step === "submitting" && <p className="text-sm text-gray-400">Recording receipt…</p>}

      {flow.step === "done" && (
        <div className="space-y-5 text-center">
          <p className="text-lg font-bold text-white">Received</p>
          {flow.lastResult?.lpn && (
            <div className="flex justify-center"><LpnChip lpn={flow.lastResult.lpn} /></div>
          )}
          {flow.lastResult?.receipt_line_status === "exception" && (
            <p className="rounded-xl border border-amber-800/70 bg-amber-950/70 p-3 text-sm text-amber-200">
              This line exceeds the over-receipt tolerance and needs supervisor approval before the receipt can close.
            </p>
          )}
          <div className="space-y-2.5">
            {flow.lastResult?.putaway_task_id && (
              <Link
                href={`/floor/putaway?task=${flow.lastResult.putaway_task_id}`}
                className="block w-full rounded-xl bg-primary px-4 py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover"
              >
                Put Away Now
              </Link>
            )}
            <button
              type="button"
              onClick={flow.receiveAnother}
              className="w-full rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 text-sm font-medium text-gray-300 transition-all hover:bg-gray-700 hover:text-white"
            >
              Receive Another Item
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function StepPrompt({
  title,
  hint,
  value,
  onChange,
  onSubmit,
  inputRef,
}: {
  title: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <div className="space-y-4 rounded-2xl border border-gray-800 bg-gray-900 p-5 text-center">
      <div className="mx-auto flex size-14 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-500/10 text-purple-400">
        <Inbox className="size-7" />
      </div>
      <div>
        <p className="text-lg font-bold text-white">{title}</p>
        <p className="mt-1 text-sm text-gray-400">{hint}</p>
      </div>
      <form onSubmit={onSubmit}>
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoFocus
          autoComplete="off"
          placeholder="Scan or type code"
          className="w-full rounded-xl border border-gray-700 bg-gray-950 py-3.5 text-center font-mono text-sm tracking-wide text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
        />
      </form>
    </div>
  );
}
