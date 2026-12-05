"use client";

import { useCallback, useState } from "react";
import {
  floorOpenReceipt,
  floorReceiveLine,
  floorResolveLocation,
  floorResolveSku,
  type ReceiveLineInput,
  type ReceiveLineResult,
  type ResolvedLocation,
  type ResolvedSku,
} from "@/app/floor/actions";
import { classifyBarcode } from "@/lib/floor/barcode-classify";
import { useFloorFeedback } from "@/lib/floor/feedback";
import { useOfflineQueue, type ActionHandler } from "@/lib/floor/offline-queue";

/**
 * Scan-to-Receive (Sprint 7 §3.2), built as its own hook — same precedent as
 * Sprint 6's use-move-flow.ts: a second flow still doesn't justify factoring
 * out a generic flow engine. A third (Put Away, in this same sprint) is its
 * own hook too, for the same reason — see use-putaway-flow.ts.
 */

type ReceiveStep = "start" | "scan-sku" | "details" | "scan-serials" | "scan-location" | "submitting" | "done";

const NON_RETRYABLE_CODES = new Set([
  "scope_denied",
  "device_blocked",
  "device_retired",
  "device_not_authorized",
  "facility_required",
  "invalid_idempotency_key",
  "invalid_quantity",
  "uom_not_configured",
  "duplicate_serial",
  "receipt_not_found",
  "receipt_closed",
  "sku_not_found",
  "session_invalid",
]);

const receiveLineHandler: ActionHandler = async (payload) => {
  const res = await floorReceiveLine(payload as ReceiveLineInput);
  if (res.ok) return res.data.status === "duplicate" ? "duplicate" : "done";
  return NON_RETRYABLE_CODES.has(res.code) ? "failed" : "retry";
};

export function useReceiveFlow() {
  const [step, setStep] = useState<ReceiveStep>("start");
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [sku, setSku] = useState<ResolvedSku | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [lotNumber, setLotNumber] = useState("");
  const [mfgDate, setMfgDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [containerType, setContainerType] = useState<"" | "pallet" | "case" | "tote" | "cart">("");
  const [serials, setSerials] = useState<string[]>([]);
  const [location, setLocation] = useState<ResolvedLocation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ReceiveLineResult | null>(null);

  const feedback = useFloorFeedback();
  const queue = useOfflineQueue<"receive_line">({ receive_line: receiveLineHandler });

  const needsSerials = sku ? sku.tracking_class === "serial" || sku.tracking_class === "lot_serial" : false;
  const needsLot = sku ? sku.tracking_class === "lot" || sku.tracking_class === "lot_serial" : false;

  const resetToSku = useCallback(() => {
    setSku(null);
    setQuantity(1);
    setLotNumber("");
    setMfgDate("");
    setExpiryDate("");
    setContainerType("");
    setSerials([]);
    setLocation(null);
    setNotice(null);
    setStep("scan-sku");
  }, []);

  const startReceipt = useCallback(async (asnId: string | null) => {
    const res = await floorOpenReceipt(asnId);
    if (!res.ok) {
      feedback.playError(res.message);
      return;
    }
    setReceiptId(res.data.receipt_id);
    feedback.playSuccess();
    resetToSku();
  }, [feedback, resetToSku]);

  const scanSku = useCallback(
    async (raw: string) => {
      const classified = classifyBarcode(raw);
      const res = await floorResolveSku(classified.value);
      if (!res.ok) {
        feedback.playError(res.message);
        return;
      }
      if (!res.data) {
        feedback.playWarning();
        setNotice(`"${classified.value}" doesn't match a known SKU or barcode.`);
        return;
      }
      setSku(res.data);
      setQuantity(1);
      setNotice(null);
      feedback.playSuccess();
      setStep("details");
    },
    [feedback]
  );

  const confirmDetails = useCallback(() => {
    if (quantity <= 0) {
      setNotice("Enter a quantity greater than zero.");
      return;
    }
    if (needsLot && !lotNumber.trim()) {
      setNotice("A lot number is required for this SKU.");
      return;
    }
    setNotice(null);
    if (needsSerials) {
      setSerials([]);
      setStep("scan-serials");
    } else {
      setStep("scan-location");
    }
  }, [quantity, needsLot, lotNumber, needsSerials]);

  const scanSerial = useCallback(
    (raw: string) => {
      const classified = classifyBarcode(raw);
      const value = classified.gs1?.serial ?? classified.value;
      setSerials((prev) => {
        if (prev.includes(value)) {
          feedback.playWarning();
          setNotice(`"${value}" was already scanned for this batch.`);
          return prev;
        }
        feedback.playSuccess();
        setNotice(null);
        const next = [...prev, value];
        if (next.length >= quantity) {
          setStep("scan-location");
        }
        return next;
      });
    },
    [feedback, quantity]
  );

  const undoLastSerial = useCallback(() => {
    setSerials((prev) => prev.slice(0, -1));
  }, []);

  const submit = useCallback(
    async (loc: ResolvedLocation) => {
      if (!receiptId || !sku) return;
      setStep("submitting");
      const idempotencyKey = `floor-receive-${crypto.randomUUID()}`;
      const payload: ReceiveLineInput = {
        idempotencyKey,
        receiptId,
        skuId: sku.sku_id,
        locationId: loc.id,
        quantity,
        uomLevel: sku.uom_level,
        lotNumber: needsLot ? lotNumber.trim() : null,
        mfgDate: mfgDate || null,
        expiryDate: expiryDate || null,
        serialNumbers: needsSerials ? serials : null,
        containerType: containerType || null,
      };

      if (!queue.isOnline) {
        await queue.enqueue({ id: idempotencyKey, kind: "receive_line", payload });
        feedback.playWarning();
        setNotice("Offline — receipt queued, will sync once back online.");
        setStep("done");
        return;
      }

      const res = await floorReceiveLine(payload);
      if (res.ok) {
        feedback.playSuccess();
        setLastResult(res.data);
        setStep("done");
      } else if (NON_RETRYABLE_CODES.has(res.code)) {
        feedback.playError(res.message);
        setStep("scan-location");
      } else {
        await queue.enqueue({ id: idempotencyKey, kind: "receive_line", payload });
        feedback.playWarning();
        setNotice("Couldn't reach the server — receipt queued, will retry automatically.");
        setStep("done");
      }
    },
    [receiptId, sku, quantity, needsLot, lotNumber, mfgDate, expiryDate, needsSerials, serials, containerType, queue, feedback]
  );

  const scanLocation = useCallback(
    async (raw: string) => {
      const classified = classifyBarcode(raw);
      const res = await floorResolveLocation(classified.value);
      if (!res.ok) {
        feedback.playError(res.message);
        return;
      }
      if (!res.data) {
        feedback.playWarning();
        setNotice(`"${classified.value}" isn't a known location. Scan the dock/staging location.`);
        return;
      }
      setLocation(res.data);
      setNotice(null);
      await submit(res.data);
    },
    [feedback, submit]
  );

  return {
    step,
    receiptId,
    sku,
    quantity,
    lotNumber,
    mfgDate,
    expiryDate,
    containerType,
    serials,
    location,
    notice,
    lastResult,
    feedback,
    needsSerials,
    needsLot,
    pendingCount: queue.pendingCount,
    isOnline: queue.isOnline,
    setQuantity,
    setLotNumber,
    setMfgDate,
    setExpiryDate,
    setContainerType,
    startReceipt,
    scanSku,
    confirmDetails,
    scanSerial,
    undoLastSerial,
    scanLocation,
    receiveAnother: resetToSku,
    reset: useCallback(() => {
      setReceiptId(null);
      resetToSku();
      setStep("start");
    }, [resetToSku]),
  };
}
