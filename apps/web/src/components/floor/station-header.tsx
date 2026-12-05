"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { loginFloorWorker, logoutFloorWorker, type FloorWorkerSession } from "@/app/floor-login/actions";
import type { FloorStation } from "@/app/floor/actions";
import { useDeviceId } from "@/lib/device-id";
import { extractBadgeToken } from "@/lib/badge";
import { detectBrowserPrint } from "@/lib/floor/printer";
import { listQueuedActions } from "@/lib/floor/offline-queue";

const IDLE_LOCK_MS = 120_000;

export function StationHeader({
  session: initialSession,
  station,
}: {
  session: FloorWorkerSession;
  station: FloorStation | null;
}) {
  const router = useRouter();
  const deviceId = useDeviceId();
  const [session, setSession] = useState(initialSession);
  const [locked, setLocked] = useState(false);
  const [printerOnline, setPrinterOnline] = useState<boolean | null>(null);
  const [isOnline, setIsOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const [pendingCount, setPendingCount] = useState(0);

  useEffect(() => {
    function onOnline() {
      setIsOnline(true);
    }
    function onOffline() {
      setIsOnline(false);
    }
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    const refreshCount = () => listQueuedActions().then((items) => setPendingCount(items.length));
    const initial = setTimeout(refreshCount, 0);
    const interval = setInterval(refreshCount, 5_000);
    return () => {
      clearTimeout(initial);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (station?.printer?.connector_type !== "browser_print") return;
    let cancelled = false;
    detectBrowserPrint().then((ok) => {
      if (!cancelled) setPrinterOnline(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [station?.printer?.connector_type]);

  // Idle auto-lock: any floor worker can be interrupted mid-shift; locking
  // after inactivity protects against the next person at the station acting
  // as the last badged-in worker.
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetIdleTimer = useCallback(() => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setLocked(true), IDLE_LOCK_MS);
  }, []);
  useEffect(() => {
    const events = ["mousedown", "keydown", "touchstart", "scroll"] as const;
    events.forEach((ev) => window.addEventListener(ev, resetIdleTimer, { passive: true }));
    resetIdleTimer();
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, [resetIdleTimer]);

  const facilityName = station?.facility_name ?? session.device?.facility_name ?? null;

  return (
    <>
      <header className="flex items-center justify-between gap-3 border-b border-gray-800 bg-gray-950 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
            VP
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-white">
              {session.first_name} {session.last_name}
              <span className="ml-2 font-mono text-xs font-normal text-purple-400">{session.worker_code}</span>
            </p>
            <p className="truncate text-xs text-gray-400">
              {facilityName ?? "No warehouse"} {station?.station_type && `· ${station.station_type}`}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {pendingCount > 0 && (
            <span className="rounded-full border border-amber-800/70 bg-amber-950/70 px-2 py-1 text-[11px] font-semibold text-amber-200">
              {pendingCount} queued
            </span>
          )}
          <span
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
              isOnline
                ? "border-emerald-800/60 bg-emerald-950/60 text-emerald-300"
                : "border-red-800/70 bg-red-950/70 text-red-200"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${isOnline ? "bg-emerald-400 animate-pulse" : "bg-red-400"}`} />
            {isOnline ? "Online" : "Offline"}
          </span>
          {station?.printer && (
            <span
              className="hidden items-center gap-1.5 rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-[11px] text-gray-300 sm:flex"
              title={station.printer.name}
            >
              <svg className="size-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 9V4h12v5M6 18h12v4H6v-4zm-3-4h18a1 1 0 011 1v3a1 1 0 01-1 1h-2v-3H5v3H3a1 1 0 01-1-1v-3a1 1 0 011-1z" />
              </svg>
              {station.printer.connector_type === "pdf_only"
                ? "PDF"
                : printerOnline === false
                  ? "Offline"
                  : "Zebra"}
            </span>
          )}
          <button
            type="button"
            onClick={() => setLocked(true)}
            className="rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-gray-300 transition-colors hover:bg-gray-800 hover:text-white"
          >
            Lock
          </button>
          <Link
            href="/floor"
            className="rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-gray-300 transition-colors hover:bg-gray-800 hover:text-white"
          >
            Tasks
          </Link>
        </div>
      </header>

      {locked && (
        <LockOverlay
          session={session}
          deviceId={deviceId}
          onResume={(newSession) => {
            setSession(newSession);
            setLocked(false);
            router.refresh();
          }}
          onSignOut={async () => {
            await logoutFloorWorker();
            router.push("/floor-login");
          }}
        />
      )}
    </>
  );
}

function LockOverlay({
  session,
  deviceId,
  onResume,
  onSignOut,
}: {
  session: FloorWorkerSession;
  deviceId: string | null;
  onResume: (session: FloorWorkerSession) => void;
  onSignOut: () => void;
}) {
  const [mode, setMode] = useState<"resume" | "switch-badge" | "switch-pin">("resume");
  const [badgeToken, setBadgeToken] = useState("");
  const [pin, setPin] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [isPending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [mode]);

  const submitPin = (badge: string, currentPin: string) => {
    if (currentPin.length < 4) {
      setErrorMsg("PIN must be at least 4 digits.");
      return;
    }
    startTransition(async () => {
      setErrorMsg("");
      const res = await loginFloorWorker(badge, currentPin, deviceId);
      if (res.ok && res.session) {
        onResume(res.session);
      } else {
        setErrorMsg(res.error || "Authentication failed.");
        setPin("");
      }
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/95 p-6 backdrop-blur-sm">
      <div className="w-full max-w-sm space-y-5 rounded-2xl border border-gray-800 bg-gray-900 p-6 text-center shadow-2xl">
        <div className="mx-auto flex size-14 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-500/10 text-purple-400">
          <svg className="size-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-amber-800/70 bg-amber-950/70 p-3 text-xs font-medium text-amber-200">
            {errorMsg}
          </div>
        )}

        {mode === "resume" && (
          <>
            <div>
              <p className="text-lg font-bold text-white">Station Locked</p>
              <p className="mt-1 text-sm text-gray-400">
                {session.first_name} {session.last_name} · enter PIN to resume
              </p>
            </div>
            <input
              ref={inputRef}
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, "");
                setPin(val);
                if (val.length === 6) submitPin(session.worker_code, val);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && pin.length >= 4) submitPin(session.worker_code, pin);
              }}
              placeholder="PIN"
              className="w-full rounded-xl border border-gray-700 bg-gray-950 py-3 text-center font-mono text-2xl tracking-[0.5em] text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
              autoComplete="off"
            />
            <button
              type="button"
              disabled={isPending || pin.length < 4}
              onClick={() => submitPin(session.worker_code, pin)}
              className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground transition-all hover:bg-primary-hover disabled:opacity-40"
            >
              {isPending ? "Verifying…" : "Resume"}
            </button>
            <div className="flex items-center justify-between pt-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg("");
                  setPin("");
                  setMode("switch-badge");
                }}
                className="font-medium text-gray-400 hover:text-white"
              >
                Switch worker
              </button>
              <button type="button" onClick={onSignOut} className="font-medium text-gray-400 hover:text-white">
                End shift
              </button>
            </div>
          </>
        )}

        {mode === "switch-badge" && (
          <>
            <div>
              <p className="text-lg font-bold text-white">Switch Worker</p>
              <p className="mt-1 text-sm text-gray-400">Scan or type the next worker&apos;s badge</p>
            </div>
            <input
              ref={inputRef}
              type="text"
              value={badgeToken}
              onChange={(e) => {
                const token = extractBadgeToken(e.target.value);
                if (token) {
                  setBadgeToken(token);
                  setMode("switch-pin");
                } else {
                  setBadgeToken(e.target.value);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && badgeToken.trim()) setMode("switch-pin");
              }}
              placeholder="Badge code"
              className="w-full rounded-xl border border-gray-700 bg-gray-950 py-3 text-center font-mono text-sm tracking-wide text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => setMode("resume")}
              className="text-xs font-medium text-gray-400 hover:text-white"
            >
              ← Back
            </button>
          </>
        )}

        {mode === "switch-pin" && (
          <>
            <div>
              <p className="text-lg font-bold text-white">Enter PIN</p>
              <p className="mt-1 font-mono text-xs text-purple-400">{badgeToken}</p>
            </div>
            <input
              ref={inputRef}
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, "");
                setPin(val);
                if (val.length === 6) submitPin(badgeToken, val);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && pin.length >= 4) submitPin(badgeToken, pin);
              }}
              placeholder="PIN"
              className="w-full rounded-xl border border-gray-700 bg-gray-950 py-3 text-center font-mono text-2xl tracking-[0.5em] text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
              autoComplete="off"
            />
            <button
              type="button"
              disabled={isPending || pin.length < 4}
              onClick={() => submitPin(badgeToken, pin)}
              className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground transition-all hover:bg-primary-hover disabled:opacity-40"
            >
              {isPending ? "Verifying…" : "Sign In"}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("switch-badge");
                setPin("");
              }}
              className="text-xs font-medium text-gray-400 hover:text-white"
            >
              ← Back
            </button>
          </>
        )}
      </div>
    </div>
  );
}
