"use client";

import { useEffect, useRef } from "react";

/**
 * Hardware keyboard-wedge scanner capture (Sprint 6 §3.2). Scanners type
 * their payload as a fast keystroke burst terminated by Enter; this tells
 * that apart from a human typing by inter-key timing, the same approach
 * already used in floor-login's badge field, generalized so every floor
 * screen can capture scans without a focused input.
 */
export interface UseScannerInputOptions {
  /** Called with the raw scanned text (before the terminator key). */
  onScan: (raw: string) => void;
  /** Disables capture (e.g. while a modal with its own text input is open). */
  enabled?: boolean;
  /** Key that ends a scan burst. Most wedge scanners are configured to send Enter. */
  terminator?: string;
  /** Bursts faster than this (ms) are scanner input; slower is manual typing. */
  maxInterKeyMs?: number;
  /** Minimum raw length to accept on terminator (filters stray Enter presses). */
  minLength?: number;
}

export function useScannerInput({
  onScan,
  enabled = true,
  terminator = "Enter",
  maxInterKeyMs = 35,
  minLength = 3,
}: UseScannerInputOptions) {
  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  });

  useEffect(() => {
    if (!enabled) return;

    let buffer = "";
    let lastKeyTime = Date.now();

    function handleKeyDown(e: KeyboardEvent) {
      // Let a focused text input/textarea handle its own typing (e.g. the
      // "Type code" manual-entry field, or qty keypad); the scanner still
      // reaches us via its own burst even without a focused element.
      const activeEl = document.activeElement;
      const isTypingField =
        activeEl instanceof HTMLElement &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA") &&
        !activeEl.dataset.scannerPassthrough;
      if (isTypingField) return;

      const now = Date.now();
      const gap = now - lastKeyTime;
      lastKeyTime = now;

      if (e.key === terminator) {
        const raw = buffer;
        buffer = "";
        if (raw.length >= minLength) {
          e.preventDefault();
          onScanRef.current(raw);
        }
        return;
      }

      if (gap > maxInterKeyMs) {
        // Too slow to be a scanner burst: a human started typing elsewhere; reset.
        buffer = "";
      }

      if (e.key.length === 1) {
        buffer += e.key;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled, terminator, maxInterKeyMs, minLength]);
}
