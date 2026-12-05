"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * IndexedDB-backed reconnect queue (Sprint 6 §3.5). Any floor action that
 * writes to the server is enqueued here first with a stable client
 * idempotency key; a background flusher drains it in order whenever the
 * browser is online, with exponential backoff on failure. The server side of
 * "safe replay" is the idempotency_key handling already built into
 * record_floor_event(s) and this sprint's floor_move_inventory/
 * floor_move_container wrappers — this queue is what makes sure a scan made
 * while offline is retried until one of those calls actually lands.
 */

export interface QueuedAction<TKind extends string = string> {
  id: string; // the idempotency_key; doubles as the IndexedDB key
  kind: TKind;
  payload: unknown;
  createdAt: number;
  attempts: number;
  lastError?: string;
}

export type FlushOutcome = "done" | "duplicate" | "retry" | "failed";

const DB_NAME = "vp_floor_queue";
const STORE = "actions";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

export async function enqueueAction<TKind extends string>(action: Omit<QueuedAction<TKind>, "createdAt" | "attempts">) {
  const full: QueuedAction<TKind> = { ...action, createdAt: Date.now(), attempts: 0 };
  await withStore("readwrite", (store) => store.put(full));
  return full;
}

export async function listQueuedActions<TKind extends string>(): Promise<QueuedAction<TKind>[]> {
  const all = await withStore<QueuedAction<TKind>[]>("readonly", (store) => store.getAll() as IDBRequest<QueuedAction<TKind>[]>);
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

async function removeAction(id: string) {
  await withStore("readwrite", (store) => store.delete(id));
}

async function bumpAttempt(id: string, error: string) {
  const item = await withStore<QueuedAction | undefined>("readonly", (store) => store.get(id));
  if (!item) return;
  item.attempts += 1;
  item.lastError = error;
  await withStore("readwrite", (store) => store.put(item));
}

/** Backoff schedule: items that failed recently are skipped on this flush pass. */
function backoffMs(attempts: number) {
  return Math.min(30_000, 1000 * 2 ** attempts);
}

export type ActionHandler = (payload: unknown) => Promise<FlushOutcome>;

/**
 * Drains the queue in order. Each kind of action has its own handler (the
 * caller wires these to the relevant server action, e.g. floorMoveInventory).
 * "duplicate" and "done" both remove the item (the server already has it);
 * "retry" leaves it queued for the next flush; "failed" removes it too but
 * the caller should surface `lastError` to the worker rather than retry
 * forever on something that will never succeed (e.g. scope_denied).
 */
export async function flushQueue<TKind extends string>(handlers: Record<TKind, ActionHandler>) {
  const items = await listQueuedActions<TKind>();
  for (const item of items) {
    const sinceLast = Date.now() - item.createdAt;
    if (item.attempts > 0 && sinceLast < backoffMs(item.attempts)) continue;

    const handler = handlers[item.kind];
    if (!handler) continue;

    try {
      const outcome = await handler(item.payload);
      if (outcome === "done" || outcome === "duplicate" || outcome === "failed") {
        await removeAction(item.id);
      }
      // "retry" (network/transient): leave queued, bump backoff below.
      if (outcome === "retry") await bumpAttempt(item.id, "transient failure, will retry");
    } catch (err) {
      await bumpAttempt(item.id, err instanceof Error ? err.message : "unknown error");
    }
  }
}

export interface UseOfflineQueueResult<TKind extends string> {
  pendingCount: number;
  isOnline: boolean;
  /** Queues an action and immediately tries to flush (no-op network wait if offline). */
  enqueue: (action: Omit<QueuedAction<TKind>, "createdAt" | "attempts">) => Promise<void>;
  flushNow: () => Promise<void>;
}

export function useOfflineQueue<TKind extends string>(handlers: Record<TKind, ActionHandler>): UseOfflineQueueResult<TKind> {
  const [pendingCount, setPendingCount] = useState(0);
  const [isOnline, setIsOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  const refreshCount = useCallback(async () => {
    const items = await listQueuedActions<TKind>();
    setPendingCount(items.length);
  }, []);

  const flushNow = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    await flushQueue(handlersRef.current);
    await refreshCount();
  }, [refreshCount]);

  useEffect(() => {
    // Deferred (not called directly in the effect body): an initial load of
    // external state, same as the periodic/online-triggered flushes below.
    const initial = setTimeout(() => {
      refreshCount();
      flushNow();
    }, 0);
    function onOnline() {
      setIsOnline(true);
      flushNow();
    }
    function onOffline() {
      setIsOnline(false);
    }
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    // Periodic safety-net flush in case the 'online' event is missed (some
    // browsers don't fire it reliably after flaky Wi-Fi in deep racking).
    const interval = setInterval(flushNow, 15_000);
    return () => {
      clearTimeout(initial);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      clearInterval(interval);
    };
  }, [refreshCount, flushNow]);

  const enqueue = useCallback(
    async (action: Omit<QueuedAction<TKind>, "createdAt" | "attempts">) => {
      await enqueueAction(action);
      await refreshCount();
      flushNow();
    },
    [refreshCount, flushNow]
  );

  return { pendingCount, isOnline, enqueue, flushNow };
}
