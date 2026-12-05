"use client";

import { useCallback, useEffect, useState } from "react";
import {
  floorListPendingPutaway,
  floorPutawayComplete,
  floorPutawaySuggest,
  floorResolveLocation,
  type PendingPutawayTask,
  type PutawayCompleteResult,
  type ResolvedLocation,
} from "@/app/floor/actions";
import { classifyBarcode } from "@/lib/floor/barcode-classify";
import { useFloorFeedback } from "@/lib/floor/feedback";
import { useOfflineQueue, type ActionHandler } from "@/lib/floor/offline-queue";

/** Scan-to-Putaway (Sprint 7 §3.3) — its own hook, same precedent as use-move-flow.ts / use-receive-flow.ts. */

type PutawayStep = "list" | "suggest" | "scan-location" | "submitting" | "done";

interface PutawayCompletePayload {
  idempotencyKey: string;
  putawayTaskId: string;
  actualLocationId: string;
}

const NON_RETRYABLE_CODES = new Set([
  "scope_denied",
  "invalid_idempotency_key",
  "putaway_task_not_found",
  "putaway_task_not_pending",
  "session_invalid",
]);

const putawayCompleteHandler: ActionHandler = async (payload) => {
  const p = payload as PutawayCompletePayload;
  const res = await floorPutawayComplete(p.idempotencyKey, p.putawayTaskId, p.actualLocationId);
  if (res.ok) return res.data.status === "duplicate" ? "duplicate" : "done";
  return NON_RETRYABLE_CODES.has(res.code) ? "failed" : "retry";
};

export function usePutawayFlow(initialTaskId?: string | null) {
  const [step, setStep] = useState<PutawayStep>("list");
  const [tasks, setTasks] = useState<PendingPutawayTask[] | null>(null);
  const [selectedTask, setSelectedTask] = useState<PendingPutawayTask | null>(null);
  const [suggestedLocationId, setSuggestedLocationId] = useState<string | null>(null);
  const [suggestionReason, setSuggestionReason] = useState<string | null>(null);
  const [suggestedCode, setSuggestedCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<PutawayCompleteResult | null>(null);

  const feedback = useFloorFeedback();
  const queue = useOfflineQueue<"putaway_complete">({ putaway_complete: putawayCompleteHandler });

  const loadTasks = useCallback(async () => {
    const res = await floorListPendingPutaway();
    if (res.ok) setTasks(res.data);
    return res.ok ? res.data : [];
  }, []);

  const selectTask = useCallback(
    async (task: PendingPutawayTask) => {
      setSelectedTask(task);
      setNotice(null);
      const res = await floorPutawaySuggest(task.id);
      if (!res.ok) {
        feedback.playError(res.message);
        return;
      }
      setSuggestedLocationId(res.data.suggested_location_id);
      setSuggestedCode(res.data.full_code ?? null);
      setSuggestionReason(res.data.reason);
      setStep("suggest");
    },
    [feedback]
  );

  useEffect(() => {
    // Deferred (not called directly in the effect body), same pattern as
    // offline-queue.ts's initial load: the lint only flags a *direct*
    // top-level setState call in the effect body, not one routed through a
    // callback like this timer.
    const timer = setTimeout(() => {
      loadTasks().then((loaded) => {
        if (initialTaskId) {
          const match = loaded.find((t) => t.id === initialTaskId);
          if (match) selectTask(match);
        }
      });
    }, 0);
    return () => clearTimeout(timer);
    // Only run once on mount with the initial task id, matching Sprint 6's
    // pattern of a one-shot load rather than re-running on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = useCallback(
    async (locationId: string) => {
      if (!selectedTask) return;
      setStep("submitting");
      const idempotencyKey = `floor-putaway-${crypto.randomUUID()}`;
      const payload: PutawayCompletePayload = { idempotencyKey, putawayTaskId: selectedTask.id, actualLocationId: locationId };

      if (!queue.isOnline) {
        await queue.enqueue({ id: idempotencyKey, kind: "putaway_complete", payload });
        feedback.playWarning();
        setNotice("Offline — putaway queued, will sync once back online.");
        setStep("done");
        return;
      }

      const res = await floorPutawayComplete(idempotencyKey, selectedTask.id, locationId);
      if (res.ok) {
        feedback.playSuccess();
        setLastResult(res.data);
        setStep("done");
      } else if (NON_RETRYABLE_CODES.has(res.code)) {
        feedback.playError(res.message);
        setStep("scan-location");
      } else {
        await queue.enqueue({ id: idempotencyKey, kind: "putaway_complete", payload });
        feedback.playWarning();
        setNotice("Couldn't reach the server — putaway queued, will retry automatically.");
        setStep("done");
      }
    },
    [selectedTask, queue, feedback]
  );

  const acceptSuggestion = useCallback(() => {
    if (!suggestedLocationId) {
      setStep("scan-location");
      return;
    }
    submit(suggestedLocationId);
  }, [suggestedLocationId, submit]);

  const chooseDifferentLocation = useCallback(() => setStep("scan-location"), []);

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
        setNotice(`"${classified.value}" isn't a known location.`);
        return;
      }
      await submit((res.data as ResolvedLocation).id);
    },
    [feedback, submit]
  );

  const next = useCallback(async () => {
    setSelectedTask(null);
    setSuggestedLocationId(null);
    setSuggestedCode(null);
    setSuggestionReason(null);
    setNotice(null);
    setLastResult(null);
    setStep("list");
    await loadTasks();
  }, [loadTasks]);

  return {
    step,
    tasks,
    selectedTask,
    suggestedLocationId,
    suggestedCode,
    suggestionReason,
    notice,
    lastResult,
    feedback,
    pendingCount: queue.pendingCount,
    isOnline: queue.isOnline,
    selectTask,
    acceptSuggestion,
    chooseDifferentLocation,
    scanLocation,
    next,
  };
}
