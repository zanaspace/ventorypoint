import { LotExpiryBadge } from "./lot-expiry-badge";

export interface ProductCardData {
  skuCode: string;
  skuName: string;
  trackingClass?: string;
  images?: string[] | null;
  clientName?: string | null;
  lotNumber?: string | null;
  expiryDate?: string | null;
  expiryStatus?: string | null;
  serialNumber?: string | null;
}

export function ProductCard({ data }: { data: ProductCardData }) {
  const image = data.images?.[0];
  return (
    <div className="flex items-center gap-4 rounded-xl border border-gray-800 bg-gray-900 p-4">
      <div className="size-16 shrink-0 overflow-hidden rounded-lg border border-gray-700 bg-gray-950">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image} alt="" className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center text-gray-600">
            <svg className="size-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
            </svg>
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-lg font-bold text-white">{data.skuName}</p>
        <p className="font-mono text-sm text-purple-300">{data.skuCode}</p>
        {data.clientName && <p className="truncate text-xs text-gray-400">{data.clientName}</p>}
        {(data.lotNumber || data.expiryDate) && (
          <LotExpiryBadge lotNumber={data.lotNumber} expiryDate={data.expiryDate} expiryStatus={data.expiryStatus} />
        )}
        {data.serialNumber && (
          <span className="block font-mono text-xs text-gray-400">SN {data.serialNumber}</span>
        )}
      </div>
    </div>
  );
}
