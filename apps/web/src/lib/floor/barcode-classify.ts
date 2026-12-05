import { parseGS1, looksLikeGS1, type GS1Fields } from "./gs1-parser";
import { extractBadgeToken } from "@/lib/badge";

/**
 * Lightweight, local-only first pass over a raw scan (Sprint 6 §3.2). It only
 * recognizes shapes that never need a database round-trip (badges, GS1
 * payloads, container LPNs by their generated prefix). Deciding whether a
 * plain code is a location, a SKU or something else needs real data (location
 * naming-convention aliases, SKU barcodes) and happens server-side via
 * `floorResolveScan` (wraps `floor_where_is_it`) — this function's job is only
 * to give the UI something to show instantly, before that round-trip returns.
 */

export type LocalScanClass = "badge" | "gs1" | "lpn" | "raw";

export interface ClassifiedScan {
  type: LocalScanClass;
  /** The value to send on for server resolution (badge token, LPN code, or the raw string). */
  value: string;
  gs1?: GS1Fields;
}

/** Containers are minted as "LPN-" + digits (see Sprint 5 container generation). */
const LPN_PREFIX_RE = /^LPN-[A-Z0-9-]+$/i;

export function classifyBarcode(raw: string): ClassifiedScan {
  const trimmed = raw.trim();

  const badge = extractBadgeToken(trimmed);
  if (badge) return { type: "badge", value: badge };

  if (looksLikeGS1(trimmed)) {
    const gs1 = parseGS1(trimmed);
    if (gs1) return { type: "gs1", value: trimmed, gs1 };
  }

  if (LPN_PREFIX_RE.test(trimmed)) {
    return { type: "lpn", value: trimmed.toUpperCase() };
  }

  return { type: "raw", value: trimmed };
}
