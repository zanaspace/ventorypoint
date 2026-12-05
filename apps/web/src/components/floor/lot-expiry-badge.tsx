const STYLES: Record<string, string> = {
  ok: "bg-emerald-950/60 border-emerald-800/60 text-emerald-300",
  near_expiry: "bg-amber-950/70 border-amber-800/70 text-amber-200",
  expired: "bg-red-950/80 border-red-800/80 text-red-200",
};

const LABELS: Record<string, string> = {
  ok: "OK",
  near_expiry: "Near Expiry",
  expired: "EXPIRED",
};

export function LotExpiryBadge({
  lotNumber,
  expiryDate,
  expiryStatus,
}: {
  lotNumber?: string | null;
  expiryDate?: string | null;
  expiryStatus?: string | null;
}) {
  if (!lotNumber && !expiryDate) return null;
  const status = expiryStatus ?? "ok";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${STYLES[status] ?? STYLES.ok}`}
    >
      {lotNumber && <span className="font-mono">{lotNumber}</span>}
      {expiryDate && (
        <span className="opacity-80">
          · exp {new Date(expiryDate).toLocaleDateString(undefined, { year: "2-digit", month: "short", day: "numeric" })}
        </span>
      )}
      <span className="uppercase tracking-wide">{LABELS[status] ?? status}</span>
    </span>
  );
}
