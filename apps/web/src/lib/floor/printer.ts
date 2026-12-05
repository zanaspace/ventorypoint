"use client";

import { generateCode128Svg } from "@/lib/locations/barcode-svg";

/**
 * Browser label printing (Sprint 6 §3.6). Talks to Zebra Browser Print's
 * documented local HTTP service (http://127.0.0.1:9100) when it's running on
 * the station, and falls back to the browser's native print dialog (same
 * hidden-iframe technique as Sprint 3's location label printing) otherwise —
 * so printing always works, with or without a physical Zebra driver present.
 */

const BROWSER_PRINT_BASE = "http://127.0.0.1:9100";
const DETECT_TIMEOUT_MS = 800;

export interface BrowserPrintDevice {
  name: string;
  uid: string;
  connection: string;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** True if Zebra Browser Print appears to be running on this station. */
export async function detectBrowserPrint(): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(`${BROWSER_PRINT_BASE}/available`, { method: "GET" }, DETECT_TIMEOUT_MS);
    return res.ok;
  } catch {
    return false;
  }
}

export async function listBrowserPrintDevices(): Promise<BrowserPrintDevice[]> {
  try {
    const res = await fetchWithTimeout(`${BROWSER_PRINT_BASE}/available`, { method: "GET" }, DETECT_TIMEOUT_MS);
    if (!res.ok) return [];
    const data = await res.json();
    const printers = Array.isArray(data?.printer) ? data.printer : Array.isArray(data) ? data : [];
    return printers.map((p: Record<string, unknown>) => ({
      name: String(p.name ?? p.uid ?? "Printer"),
      uid: String(p.uid ?? p.name ?? ""),
      connection: String(p.connection ?? "usb"),
    }));
  } catch {
    return [];
  }
}

/** Sends raw ZPL to a named (or the station's default) Browser Print device. */
export async function sendZplToBrowserPrint(zpl: string, deviceName?: string): Promise<boolean> {
  try {
    const devices = await listBrowserPrintDevices();
    const device = deviceName ? devices.find((d) => d.name === deviceName) : devices[0];
    if (!device) return false;
    const res = await fetchWithTimeout(
      `${BROWSER_PRINT_BASE}/write`,
      { method: "POST", headers: { "Content-Type": "text/plain" }, body: zpl },
      DETECT_TIMEOUT_MS
    );
    return res.ok;
  } catch {
    return false;
  }
}

/** Opens the native print dialog with a pre-styled label (same pattern as Sprint 3's label printing). */
export function printLabelPdfFallback(bodyHtml: string, pageSize: "2in 1in" | "4in 6in") {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "none";
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc) {
    window.print();
    return;
  }

  doc.open();
  doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8" /><title>VentoryPoint Label</title>
    <style>
      @page { size: ${pageSize}; margin: 0; }
      * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { margin: 0; padding: 0; background: #fff; color: #000; font-family: ui-sans-serif, system-ui, sans-serif; }
    </style></head><body>${bodyHtml}</body></html>`);
  doc.close();

  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (document.body.contains(iframe)) document.body.removeChild(iframe);
    }, 2000);
  }, 300);
}

export interface FloorLabelData {
  title: string; // e.g. the LPN or SKU code
  barcodeValue: string;
  subtitle?: string; // e.g. human path or SKU name
}

export function buildLpnZpl(data: FloorLabelData): string {
  return `^XA
^PW406
^LL203
^FO30,20^A0N,28,28^FD${data.title}^FS
^FO30,55^BY2,2,60^BCN,60,Y,N,N^FD${data.barcodeValue}^FS
^FO30,150^A0N,20,20^FD${(data.subtitle ?? "").slice(0, 30)}^FS
^XZ`;
}

export function buildLpnLabelHtml(data: FloorLabelData): string {
  const svg = generateCode128Svg(data.barcodeValue, 40, 1.6);
  return `
    <div style="width:2in;height:1in;padding:0.1in;border:2px solid #000;border-radius:4px;display:flex;flex-direction:column;justify-content:space-between;page-break-after:always;">
      <div style="font-family:ui-monospace,monospace;font-size:12px;font-weight:800;">${data.title}</div>
      <div>${svg}</div>
      <div style="font-size:9px;color:#444;font-family:ui-monospace,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${data.subtitle ?? ""}</div>
    </div>`;
}

/**
 * Prints one floor label: tries the station's bound Browser Print connector
 * first, falls back to the PDF/native print dialog. Returns which path was
 * used so the UI can tell the worker what happened.
 */
export async function printFloorLabel(
  data: FloorLabelData,
  opts: { connectorType: "browser_print" | "pdf_only"; browserPrintName?: string | null }
): Promise<"sent" | "pdf_fallback"> {
  if (opts.connectorType === "browser_print") {
    const sent = await sendZplToBrowserPrint(buildLpnZpl(data), opts.browserPrintName ?? undefined);
    if (sent) return "sent";
  }
  printLabelPdfFallback(buildLpnLabelHtml(data), "2in 1in");
  return "pdf_fallback";
}
