export interface LocationCardData {
  code: string;
  path?: string | null;
  locationType?: string | null;
  containerLpn?: string | null;
}

export function LocationCard({ data, label }: { data: LocationCardData; label?: string }) {
  return (
    <div className="flex items-center gap-4 rounded-xl border border-gray-800 bg-gray-900 p-4">
      <div className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-gray-700 bg-gray-950 text-purple-400">
        <svg className="size-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 7v10l9 4 9-4V7l-9-4-9 4zm0 0l9 4m0 0l9-4m-9 4v10" />
        </svg>
      </div>
      <div className="min-w-0 flex-1">
        {label && <p className="text-xs uppercase tracking-wide text-gray-500">{label}</p>}
        <p className="truncate font-mono text-xl font-bold text-white">{data.code}</p>
        {data.path && <p className="truncate text-xs text-gray-400">{data.path}</p>}
        {data.containerLpn && (
          <p className="mt-1 font-mono text-xs text-amber-300">in LPN {data.containerLpn}</p>
        )}
      </div>
    </div>
  );
}
