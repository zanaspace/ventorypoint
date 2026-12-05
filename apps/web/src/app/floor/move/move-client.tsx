"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useScannerInput } from "@/lib/floor/scanner-input";
import { useMoveFlow } from "./use-move-flow";
import { LocationCard } from "@/components/floor/location-card";
import { ProductCard } from "@/components/floor/product-card";
import { QtyEntry } from "@/components/floor/qty-entry";
import { LpnChip } from "@/components/floor/lpn-chip";
import { FeedbackOverlay } from "@/components/floor/feedback-overlay";

export function MoveClient() {
  const flow = useMoveFlow();
  const [manualInput, setManualInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const scanEnabled = flow.step === "scan-from" || flow.step === "scan-sku" || flow.step === "scan-to";

  useScannerInput({
    enabled: scanEnabled,
    onScan: (raw) => {
      setManualInput("");
      if (flow.step === "scan-from") flow.scanFrom(raw);
      else if (flow.step === "scan-sku") flow.scanSku(raw);
      else if (flow.step === "scan-to") flow.scanTo(raw);
    },
  });

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    const value = manualInput.trim();
    if (!value) return;
    setManualInput("");
    if (flow.step === "scan-from") flow.scanFrom(value);
    else if (flow.step === "scan-sku") flow.scanSku(value);
    else if (flow.step === "scan-to") flow.scanTo(value);
  };

  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <FeedbackOverlay feedback={flow.feedback} />

      <div className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link href="/floor" className="text-gray-400 hover:text-white">
            <ArrowLeft className="size-5" />
          </Link>
          <h1 className="text-xl font-bold text-white">Move</h1>
        </div>
        {flow.pendingCount > 0 && (
          <span className="rounded-full border border-amber-800/70 bg-amber-950/70 px-2.5 py-1 text-xs font-semibold text-amber-200">
            {flow.pendingCount} queued
          </span>
        )}
      </div>

      {/* Progress trail */}
      <div className="mb-6 flex items-center gap-2">
        {flow.fromLocation && <LocationCard data={{ code: flow.fromLocation.full_code, path: flow.fromLocation.human_path }} label="From" />}
        {flow.lpn && <LpnChip lpn={flow.lpn} />}
      </div>

      {flow.notice && (
        <div className="mb-5 rounded-xl border border-amber-800/70 bg-amber-950/70 p-4 text-sm text-amber-200">{flow.notice}</div>
      )}

      {flow.step === "scan-from" && (
        <StepPrompt
          title="Scan Location or Container"
          hint="Scan the location you're moving from, or scan an LPN to move a whole container."
          value={manualInput}
          onChange={setManualInput}
          onSubmit={submitManual}
          inputRef={inputRef}
        />
      )}

      {flow.step === "scan-sku" && (
        <StepPrompt
          title="Scan Item"
          hint="Scan the SKU barcode, GS1 label, lot or serial of the item you're moving."
          value={manualInput}
          onChange={setManualInput}
          onSubmit={submitManual}
          inputRef={inputRef}
        />
      )}

      {flow.step === "choose-balance" && (
        <div className="space-y-3">
          <p className="text-sm text-gray-400">Multiple matches at this location. Tap the right one.</p>
          {flow.candidates.map((c) => (
            <button key={c.balance_id} type="button" onClick={() => flow.pickBalance(c)} className="block w-full text-left">
              <ProductCard
                data={{
                  skuCode: c.sku_code,
                  skuName: c.sku_name,
                  images: c.sku_images,
                  clientName: c.client_name,
                  lotNumber: c.lot_number,
                  expiryDate: c.expiry_date,
                  expiryStatus: c.expiry_status,
                  serialNumber: c.serial_number,
                }}
              />
            </button>
          ))}
        </div>
      )}

      {flow.step === "qty" && flow.selected && (
        <div className="space-y-5">
          <ProductCard
            data={{
              skuCode: flow.selected.sku_code,
              skuName: flow.selected.sku_name,
              images: flow.selected.sku_images,
              clientName: flow.selected.client_name,
              lotNumber: flow.selected.lot_number,
              expiryDate: flow.selected.expiry_date,
              expiryStatus: flow.selected.expiry_status,
              serialNumber: flow.selected.serial_number,
            }}
          />
          <QtyEntry
            max={Math.max(1, Math.floor(flow.selected.on_hand_qty - flow.selected.allocated_qty))}
            onConfirm={flow.confirmQuantity}
          />
        </div>
      )}

      {flow.step === "scan-to" && (
        <div className="space-y-5">
          {flow.selected && (
            <ProductCard
              data={{
                skuCode: flow.selected.sku_code,
                skuName: flow.selected.sku_name,
                images: flow.selected.sku_images,
                lotNumber: flow.selected.lot_number,
                expiryDate: flow.selected.expiry_date,
                expiryStatus: flow.selected.expiry_status,
                serialNumber: flow.selected.serial_number,
              }}
            />
          )}
          {flow.quantity && <p className="text-sm text-gray-400">Moving quantity: <span className="font-mono font-bold text-white">{flow.quantity}</span></p>}
          <StepPrompt
            title="Scan Destination"
            hint="Scan the location you're moving this to."
            value={manualInput}
            onChange={setManualInput}
            onSubmit={submitManual}
            inputRef={inputRef}
          />
        </div>
      )}

      {flow.step === "submitting" && <p className="text-sm text-gray-400">Recording move…</p>}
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
        <svg className="size-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
        </svg>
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
