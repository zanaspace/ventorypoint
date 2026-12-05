"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ScanLine } from "lucide-react";
import { useScannerInput } from "@/lib/floor/scanner-input";
import { useMoveFlow } from "./use-move-flow";
import { LocationCard } from "@/components/floor/location-card";
import { ProductCard } from "@/components/floor/product-card";
import { QtyEntry } from "@/components/floor/qty-entry";
import { LpnChip } from "@/components/floor/lpn-chip";
import { FeedbackOverlay } from "@/components/floor/feedback-overlay";
import { ScanPrompt } from "@/components/floor/scan-prompt";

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

  const handleScan = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    setManualInput("");
    if (flow.step === "scan-from") flow.scanFrom(value);
    else if (flow.step === "scan-sku") flow.scanSku(value);
    else if (flow.step === "scan-to") flow.scanTo(value);
  };

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    handleScan(manualInput);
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
        <ScanPrompt
          icon={<ScanLine className="size-7" />}
          title="Scan Location or Container"
          hint="Scan the location you're moving from, or scan an LPN to move a whole container."
          value={manualInput}
          onChange={setManualInput}
          onSubmit={submitManual}
          onCameraResult={handleScan}
          inputRef={inputRef}
        />
      )}

      {flow.step === "scan-sku" && (
        <ScanPrompt
          icon={<ScanLine className="size-7" />}
          title="Scan Item"
          hint="Scan the SKU barcode, GS1 label, lot or serial of the item you're moving."
          value={manualInput}
          onChange={setManualInput}
          onSubmit={submitManual}
          onCameraResult={handleScan}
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
          <ScanPrompt
            icon={<ScanLine className="size-7" />}
            title="Scan Destination"
            hint="Scan the location you're moving this to."
            value={manualInput}
            onChange={setManualInput}
            onSubmit={submitManual}
            onCameraResult={handleScan}
            inputRef={inputRef}
          />
        </div>
      )}

      {flow.step === "submitting" && <p className="text-sm text-gray-400">Recording move…</p>}
    </div>
  );
}
