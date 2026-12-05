"use client";

/**
 * Floor-specific bottom sheet (no generic ui/sheet.tsx exists yet — this stays
 * scoped to the floor workspace rather than becoming a new shared primitive).
 * Used whenever a scan flow hits something that needs an explicit human
 * decision before continuing: a mismatch, a short-pick, a forced override.
 */
export function ConfirmExceptionSheet({
  title,
  message,
  confirmLabel = "Confirm Anyway",
  cancelLabel = "Cancel",
  destructive = true,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm animate-in fade-in duration-150">
      <div
        role="alertdialog"
        aria-labelledby="exception-sheet-title"
        className="w-full max-w-md space-y-5 rounded-t-2xl border-t border-gray-800 bg-gray-900 p-6 pb-8 shadow-2xl animate-in slide-in-from-bottom duration-200"
      >
        <div className="mx-auto h-1.5 w-12 rounded-full bg-gray-700" />
        <div className="space-y-2 text-center">
          <p id="exception-sheet-title" className="text-lg font-bold text-white">
            {title}
          </p>
          <p className="text-sm text-gray-400">{message}</p>
        </div>
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={onConfirm}
            className={`w-full rounded-xl px-4 py-3.5 text-sm font-semibold text-white shadow-sm transition-all ${
              destructive ? "bg-amber-600 hover:bg-amber-500" : "bg-primary text-primary-foreground hover:bg-primary-hover"
            }`}
          >
            {confirmLabel}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="w-full rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 text-sm font-medium text-gray-300 transition-all hover:bg-gray-700 hover:text-white"
          >
            {cancelLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
