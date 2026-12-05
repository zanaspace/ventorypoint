"use client";

import { useState } from "react";
import { Camera, ArrowRight } from "lucide-react";
import { CameraScanner } from "./camera-scanner";

interface ScanPromptProps {
  title: string;
  hint: string;
  icon: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  /** Called with the decoded text as soon as the camera reads a code — submits immediately, same as typing + Enter. */
  onCameraResult: (text: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  /** Defaults to `title` if omitted. */
  cameraTitle?: string;
}

/**
 * Shared scan step for floor flows (Receive, Move, Putaway): a hardware
 * keyboard-wedge scanner keeps working via useScannerInput + this field, and
 * this also offers the phone's own camera (CameraScanner) plus an explicit
 * "Confirm" button, since relying on an on-screen keyboard's Enter key alone
 * isn't discoverable on a touchscreen with no hardware scanner.
 */
export function ScanPrompt({ title, hint, icon, value, onChange, onSubmit, onCameraResult, inputRef, cameraTitle }: ScanPromptProps) {
  const [showCamera, setShowCamera] = useState(false);

  return (
    <div className="space-y-4 rounded-2xl border border-gray-800 bg-gray-900 p-5 text-center">
      <div className="mx-auto flex size-14 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-500/10 text-purple-400">
        {icon}
      </div>
      <div>
        <p className="text-lg font-bold text-white">{title}</p>
        <p className="mt-1 text-sm text-gray-400">{hint}</p>
      </div>
      <form onSubmit={onSubmit} className="space-y-3">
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
        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={() => setShowCamera(true)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 text-sm font-semibold text-gray-200 transition-all hover:bg-gray-700 hover:text-white active:scale-95"
          >
            <Camera className="size-4" /> Scan with Camera
          </button>
          <button
            type="submit"
            disabled={!value.trim()}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover disabled:opacity-40 active:scale-95"
          >
            Confirm <ArrowRight className="size-4" />
          </button>
        </div>
      </form>

      {showCamera && (
        <CameraScanner
          title={cameraTitle || title}
          onResult={(text) => {
            setShowCamera(false);
            onCameraResult(text);
          }}
          onClose={() => setShowCamera(false)}
        />
      )}
    </div>
  );
}
