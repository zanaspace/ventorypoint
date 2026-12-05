export function LpnChip({ lpn }: { lpn: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-1 font-mono text-sm font-semibold text-purple-300">
      <svg className="size-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 7h16M4 12h16M4 17h10" />
      </svg>
      {lpn}
    </span>
  );
}
