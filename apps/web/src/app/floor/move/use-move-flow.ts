"use client";

import { useCallback, useState } from "react";
import {
  floorMoveContainer,
  floorMoveInventory,
  floorResolveLocation,
  floorWhereIsIt,
  type MoveContainerInput,
  type MoveInventoryInput,
  type ResolvedLocation,
  type WhereIsItMatch,
} from "@/app/floor/actions";
import { classifyBarcode } from "@/lib/floor/barcode-classify";
import { useFloorFeedback } from "@/lib/floor/feedback";
import { useOfflineQueue, type ActionHandler } from "@/lib/floor/offline-queue";

/**
 * Scan-to-Move (Sprint 6 §3.7), built as its own hook rather than a generic
 * flow engine: Move is the only scan-driven flow that exists yet, and a
 * one-flow "engine" would just be indirection around this same state
 * machine. A future multi-flow engine (Sprints 7+) can factor this out once
 * there's a second flow to generalize from.
 */

type MoveStep = "scan-from" | "scan-sku" | "choose-balance" | "qty" | "scan-to" | "submitting";

type MoveKind = "inventory" | "container";

const NON_RETRYABLE_CODES = new Set([
  "scope_denied",
  "device_blocked",
  "device_retired",
  "device_not_authorized",
  "facility_required",
  "invalid_idempotency_key",
  "session_invalid",
]);

const moveInventoryHandler: ActionHandler = async (payload) => {
  const res = await floorMoveInventory(payload as MoveInventoryInput);
  if (res.ok) return res.data.status === "duplicate" ? "duplicate" : "done";
  return NON_RETRYABLE_CODES.has(res.code) ? "failed" : "retry";
};

const moveContainerHandler: ActionHandler = async (payload) => {
  const res = await floorMoveContainer(payload as MoveContainerInput);
  if (res.ok) return res.data.status === "duplicate" ? "duplicate" : "done";
  return NON_RETRYABLE_CODES.has(res.code) ? "failed" : "retry";
};

export function useMoveFlow() {
  const [step, setStep] = useState<MoveStep>("scan-from");
  const [kind, setKind] = useState<MoveKind>("inventory");
  const [fromLocation, setFromLocation] = useState<ResolvedLocation | null>(null);
  const [lpn, setLpn] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<WhereIsItMatch[]>([]);
  const [selected, setSelected] = useState<WhereIsItMatch | null>(null);
  const [quantity, setQuantity] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const feedback = useFloorFeedback();
  const queue = useOfflineQueue<"move_inventory" | "move_container">({
    move_inventory: moveInventoryHandler,
    move_container: moveContainerHandler,
  });

  const reset = useCallback(() => {
    setStep("scan-from");
    setKind("inventory");
    setFromLocation(null);
    setLpn(null);
    setCandidates([]);
    setSelected(null);
    setQuantity(null);
    setNotice(null);
  }, []);

  const scanFrom = useCallback(
    async (raw: string) => {
      const classified = classifyBarcode(raw);

      if (classified.type === "lpn") {
        setKind("container");
        setLpn(classified.value);
        feedback.playSuccess();
        setStep("scan-to");
        return;
      }

      const res = await floorResolveLocation(classified.value);
      if (!res.ok) {
        feedback.playError(res.message);
        return;
      }
      if (!res.data) {
        feedback.playWarning();
        setNotice(`"${classified.value}" isn't a known location or container. Scan a location or an LPN to begin.`);
        return;
      }
      setKind("inventory");
      setFromLocation(res.data);
      setNotice(null);
      feedback.playSuccess();
      setStep("scan-sku");
    },
    [feedback]
  );

  const pickBalance = useCallback(
    (balance: WhereIsItMatch) => {
      setSelected(balance);
      feedback.playSuccess();
      const available = Math.max(1, Math.floor(balance.on_hand_qty - balance.allocated_qty));
      if (available <= 1) {
        setQuantity(available);
        setStep("scan-to");
      } else {
        setStep("qty");
      }
    },
    [feedback]
  );

  const scanSku = useCallback(
    async (raw: string) => {
      if (!fromLocation) return;
      const classified = classifyBarcode(raw);
      const searchTerm = classified.gs1?.gtin ?? classified.gs1?.lot ?? classified.value;

      const res = await floorWhereIsIt(searchTerm);
      if (!res.ok) {
        feedback.playError(res.message);
        return;
      }
      const atLocation = res.data.filter((m) => m.location_id === fromLocation.id);
      if (atLocation.length === 0) {
        feedback.playWarning();
        setNotice(`That item wasn't found at ${fromLocation.full_code}. Scan the item as it sits in this location.`);
        return;
      }
      setNotice(null);
      if (atLocation.length === 1) {
        pickBalance(atLocation[0]);
        return;
      }
      setCandidates(atLocation);
      setStep("choose-balance");
    },
    [fromLocation, feedback, pickBalance]
  );

  const confirmQuantity = useCallback(
    (qty: number) => {
      setQuantity(qty);
      setStep("scan-to");
    },
    []
  );

  const submit = useCallback(
    async (toLocation: ResolvedLocation) => {
      setStep("submitting");
      const idempotencyKey = `floor-move-${crypto.randomUUID()}`;

      if (kind === "container" && lpn) {
        const payload: MoveContainerInput = { idempotencyKey, lpn, toLocationId: toLocation.id };
        if (!queue.isOnline) {
          await queue.enqueue({ id: idempotencyKey, kind: "move_container", payload });
          feedback.playWarning();
          setNotice("Offline — move queued, will sync once back online.");
          reset();
          return;
        }
        const res = await floorMoveContainer(payload);
        if (res.ok) {
          feedback.playSuccess();
          reset();
        } else if (NON_RETRYABLE_CODES.has(res.code)) {
          feedback.playError(res.message);
          setStep("scan-to");
        } else {
          await queue.enqueue({ id: idempotencyKey, kind: "move_container", payload });
          feedback.playWarning();
          setNotice("Couldn't reach the server — move queued, will retry automatically.");
          reset();
        }
        return;
      }

      if (kind === "inventory" && selected && fromLocation && quantity) {
        const payload: MoveInventoryInput = {
          idempotencyKey,
          fromLocationId: fromLocation.id,
          fromContainerId: selected.container_id,
          toLocationId: toLocation.id,
          skuId: selected.sku_id,
          lotId: selected.lot_id,
          serialId: selected.serial_id,
          quantity,
        };
        if (!queue.isOnline) {
          await queue.enqueue({ id: idempotencyKey, kind: "move_inventory", payload });
          feedback.playWarning();
          setNotice("Offline — move queued, will sync once back online.");
          reset();
          return;
        }
        const res = await floorMoveInventory(payload);
        if (res.ok) {
          feedback.playSuccess();
          reset();
        } else if (NON_RETRYABLE_CODES.has(res.code)) {
          feedback.playError(res.message);
          setStep("scan-to");
        } else {
          await queue.enqueue({ id: idempotencyKey, kind: "move_inventory", payload });
          feedback.playWarning();
          setNotice("Couldn't reach the server — move queued, will retry automatically.");
          reset();
        }
      }
    },
    [kind, lpn, selected, fromLocation, quantity, queue, feedback, reset]
  );

  const scanTo = useCallback(
    async (raw: string) => {
      const classified = classifyBarcode(raw);
      const res = await floorResolveLocation(classified.value);
      if (!res.ok) {
        feedback.playError(res.message);
        return;
      }
      if (!res.data) {
        feedback.playWarning();
        setNotice(`"${classified.value}" isn't a known location. Scan the destination location.`);
        return;
      }
      if (kind === "inventory" && fromLocation && res.data.id === fromLocation.id) {
        feedback.playWarning();
        setNotice("That's the same location. Scan a different destination.");
        return;
      }
      setNotice(null);
      await submit(res.data);
    },
    [kind, fromLocation, feedback, submit]
  );

  return {
    step,
    kind,
    fromLocation,
    lpn,
    candidates,
    selected,
    quantity,
    notice,
    feedback,
    pendingCount: queue.pendingCount,
    isOnline: queue.isOnline,
    scanFrom,
    scanSku,
    pickBalance,
    confirmQuantity,
    scanTo,
    reset,
  };
}
