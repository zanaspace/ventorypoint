"use client";

import { useCallback, useRef, useState } from "react";

/**
 * Unmistakable audio/visual/haptic feedback for scan outcomes (Sprint 6 §3.4).
 * Success: short green chime. Warning: amber double-beep. Error: red locked
 * state with a buzzer, requiring acknowledgement before the worker continues.
 */
export type FeedbackState = "idle" | "success" | "warning" | "error";

let sharedContext: AudioContext | null = null;
function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  sharedContext ??= new Ctor();
  return sharedContext;
}

function playTone(freq: number, durationMs: number, delayMs = 0, type: OscillatorType = "sine", gain = 0.2) {
  const ctx = getAudioContext();
  if (!ctx) return;
  const start = ctx.currentTime + delayMs / 1000;
  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gainNode.gain.setValueAtTime(0, start);
  gainNode.gain.linearRampToValueAtTime(gain, start + 0.01);
  gainNode.gain.exponentialRampToValueAtTime(0.0001, start + durationMs / 1000);
  osc.connect(gainNode);
  gainNode.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + durationMs / 1000 + 0.02);
}

export interface UseFloorFeedbackOptions {
  /** 0 to 1; muting still shows the visual flash (never the only signal). */
  volume?: number;
}

export interface FloorFeedback {
  state: FeedbackState;
  errorMessage: string | null;
  playSuccess: () => void;
  playWarning: () => void;
  playError: (message: string) => void;
  /** Clears the error lock; call from the worker's acknowledgement tap/scan. */
  acknowledge: () => void;
}

export function useFloorFeedback({ volume = 1 }: UseFloorFeedbackOptions = {}): FloorFeedback {
  const [state, setState] = useState<FeedbackState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetSoon = useCallback((ms: number) => {
    if (clearTimer.current) clearTimeout(clearTimer.current);
    clearTimer.current = setTimeout(() => setState("idle"), ms);
  }, []);

  const playSuccess = useCallback(() => {
    setState("success");
    playTone(1046.5, 110, 0, "sine", 0.22 * volume); // short, high, unmistakable "good" chime (<150ms)
    navigator.vibrate?.(40);
    resetSoon(350);
  }, [resetSoon, volume]);

  const playWarning = useCallback(() => {
    setState("warning");
    playTone(523.25, 90, 0, "square", 0.18 * volume);
    playTone(523.25, 90, 150, "square", 0.18 * volume);
    navigator.vibrate?.([60, 60, 60]);
    resetSoon(900);
  }, [resetSoon, volume]);

  const playError = useCallback(
    (message: string) => {
      if (clearTimer.current) clearTimeout(clearTimer.current);
      setState("error");
      setErrorMessage(message);
      playTone(196, 260, 0, "sawtooth", 0.28 * volume); // low buzzer
      playTone(196, 260, 320, "sawtooth", 0.28 * volume);
      navigator.vibrate?.([200, 100, 200, 100, 200]);
      // Error state does not auto-clear: it must be acknowledged.
    },
    [volume]
  );

  const acknowledge = useCallback(() => {
    setState("idle");
    setErrorMessage(null);
  }, []);

  return { state, errorMessage, playSuccess, playWarning, playError, acknowledge };
}
