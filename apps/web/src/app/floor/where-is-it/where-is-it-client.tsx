"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ArrowLeft, Search } from "lucide-react";
import { floorWhereIsIt, type WhereIsItMatch } from "@/app/floor/actions";
import { useScannerInput } from "@/lib/floor/scanner-input";
import { LocationCard } from "@/components/floor/location-card";
import { ProductCard } from "@/components/floor/product-card";

export function WhereIsItClient() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WhereIsItMatch[] | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [isPending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  const runSearch = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setErrorMsg("");
    startTransition(async () => {
      const res = await floorWhereIsIt(trimmed);
      if (res.ok) {
        setResults(res.data);
        if (res.data.length === 0) setErrorMsg("No matches found.");
      } else {
        setResults(null);
        setErrorMsg(res.message);
      }
    });
  };

  useScannerInput({
    onScan: (raw) => {
      setQuery(raw);
      runSearch(raw);
    },
  });

  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <div className="mb-5 flex items-center gap-3">
        <Link href="/floor" className="text-gray-400 hover:text-white">
          <ArrowLeft className="size-5" />
        </Link>
        <h1 className="text-xl font-bold text-white">Where Is It</h1>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query);
        }}
        className="relative mb-5"
      >
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Scan or type a SKU, LPN, lot or location"
          autoFocus
          autoComplete="off"
          className="w-full rounded-xl border border-gray-700 bg-gray-900 py-3.5 pl-4 pr-12 text-base font-mono text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
        />
        <button
          type="submit"
          disabled={isPending || !query.trim()}
          className="absolute right-2 top-2 flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground disabled:opacity-40"
        >
          <Search className="size-4" />
        </button>
      </form>

      {isPending && <p className="text-sm text-gray-400">Searching…</p>}

      {errorMsg && !isPending && (
        <div className="rounded-xl border border-amber-800/70 bg-amber-950/70 p-4 text-sm text-amber-200">{errorMsg}</div>
      )}

      {results && results.length > 0 && (
        <div className="space-y-3">
          {results.map((r) => (
            <div key={r.balance_id} className="space-y-2 rounded-2xl border border-gray-800 bg-gray-900/60 p-3">
              <LocationCard
                data={{
                  code: r.location_code,
                  path: r.location_path,
                  locationType: r.location_type,
                  containerLpn: r.container_lpn,
                }}
                label={`${r.on_hand_qty} on hand · ${r.allocated_qty} allocated`}
              />
              <ProductCard
                data={{
                  skuCode: r.sku_code,
                  skuName: r.sku_name,
                  trackingClass: r.tracking_class,
                  images: r.sku_images,
                  clientName: r.client_name,
                  lotNumber: r.lot_number,
                  expiryDate: r.expiry_date,
                  expiryStatus: r.expiry_status,
                  serialNumber: r.serial_number,
                }}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
