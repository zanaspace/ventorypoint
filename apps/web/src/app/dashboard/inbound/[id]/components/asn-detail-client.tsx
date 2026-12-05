"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronRight, Download, Upload } from "lucide-react";
import { Edit2, Trash2 } from "lucide-react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { InboundHelpTooltip } from "@/components/inbound-help-tooltip";
import { EditAsnModal } from "../../components/edit-asn-modal";
import {
  addAsnLineAction,
  approveReceiptExceptionAction,
  checkInAsnAction,
  closeReceiptAction,
  deleteAsnAction,
  importAsnLinesCsvAction,
  resolveSkuByCodeAction,
  type AsnListItem,
} from "../../actions";

interface AsnDetail {
  id: string;
  reference_number: string;
  carrier: string | null;
  expected_arrival: string | null;
  status: string;
  facility_id: string;
  client_account_id: string;
  client_accounts: { name: string; short_code: string | null } | null;
  facilities: { name: string } | null;
}

interface AsnLine {
  id: string;
  sku_id: string;
  expected_qty: number;
  uom_level: string;
  skus: { code: string; name: string } | null;
}

interface Receipt {
  id: string;
  status: string;
  opened_at: string;
  closed_at: string | null;
}

interface ReceiptLine {
  id: string;
  receipt_id: string;
  sku_id: string;
  expected_qty: number | null;
  received_qty: number;
  status: string;
  exception_reason: string | null;
  skus: { code: string; name: string } | null;
}

function downloadCsv(filename: string, rows: Record<string, unknown>[]) {
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const csv = [headers.join(","), ...rows.map((r) => headers.map((h) => `"${String(r[h] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function AsnDetailClient({
  asn,
  lines,
  receipts,
  receiptLines,
  clients,
  facilities,
}: {
  asn: AsnDetail;
  lines: AsnLine[];
  receipts: Receipt[];
  receiptLines: ReceiptLine[];
  clients: { id: string; name: string }[];
  facilities: { id: string; name: string }[];
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [newLine, setNewLine] = useState({ skuCode: "", expectedQty: "", uomLevel: "each" });

  const editTarget: AsnListItem = {
    id: asn.id,
    reference_number: asn.reference_number,
    carrier: asn.carrier,
    expected_arrival: asn.expected_arrival,
    status: asn.status,
    facility_id: asn.facility_id,
    client_account_id: asn.client_account_id,
    client_accounts: asn.client_accounts,
    facilities: asn.facilities,
  };

  const deleteAsn = async () => {
    if (!confirm(`Are you sure you want to delete ASN ${asn.reference_number}?`)) return;
    setBusy(true);
    const res = await deleteAsnAction(asn.id);
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to delete ASN");
      return;
    }
    toast.success("ASN deleted");
    router.push("/dashboard/inbound");
  };

  const checkIn = async () => {
    setBusy(true);
    const res = await checkInAsnAction(asn.id);
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to check in ASN");
      return;
    }
    toast.success("ASN checked in — now visible to floor workers at this facility.");
    router.refresh();
  };

  const addLine = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const resolved = await resolveSkuByCodeAction(asn.client_account_id, newLine.skuCode);
    if (!resolved.success) {
      toast.error(resolved.error);
      setBusy(false);
      return;
    }
    const res = await addAsnLineAction({
      asnId: asn.id,
      skuId: resolved.sku.id,
      expectedQty: parseFloat(newLine.expectedQty),
      uomLevel: newLine.uomLevel,
    });
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to add line");
      return;
    }
    toast.success(`Added line: ${resolved.sku.code} — ${newLine.expectedQty} ${newLine.uomLevel}`);
    setNewLine({ skuCode: "", expectedQty: "", uomLevel: "each" });
    router.refresh();
  };

  const importCsv = async (file: File) => {
    setBusy(true);
    const text = await file.text();
    const res = await importAsnLinesCsvAction(asn.id, asn.client_account_id, text);
    setBusy(false);
    if (fileRef.current) fileRef.current.value = "";
    if (res.errors.length > 0) {
      toast.error(`Imported ${res.created} of ${res.totalRows} rows. Errors: ${res.errors.map((e) => `row ${e.row}: ${e.reason}`).join("; ")}`);
    } else {
      toast.success(`Imported ${res.created} lines.`);
    }
    router.refresh();
  };

  const approveException = async (lineId: string) => {
    setBusy(true);
    const res = await approveReceiptExceptionAction(lineId, asn.id);
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to approve exception");
      return;
    }
    toast.success("Exception approved.");
    router.refresh();
  };

  const closeReceipt = async (receiptId: string) => {
    setBusy(true);
    const res = await closeReceiptAction(receiptId, asn.id);
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to close receipt");
      return;
    }
    const data = res.data as { over_qty: number; short_qty: number; lines: Array<Record<string, unknown>> };
    toast.success(`Receipt closed. Over: ${data.over_qty}, Short: ${data.short_qty}. Downloading discrepancy report…`);
    downloadCsv(`receipt-${receiptId}-discrepancy.csv`, data.lines);
    router.refresh();
  };

  return (
    <div className="space-y-6">
      <nav className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Link href="/dashboard" className="hover:text-foreground transition-colors">
          Dashboard
        </Link>
        <ChevronRight className="w-3.5 h-3.5" />
        <Link href="/dashboard/inbound" className="hover:text-foreground transition-colors">
          Inbound Receiving
        </Link>
        <ChevronRight className="w-3.5 h-3.5" />
        <span className="text-foreground font-medium">{asn.reference_number}</span>
      </nav>

      <div className="flex items-start justify-between">
        <div>
          <h1 className="font-mono text-xl font-bold text-foreground">{asn.reference_number}</h1>
          <p className="text-sm text-muted-foreground">
            {asn.client_accounts?.name} · {asn.facilities?.name} · {asn.carrier || "No carrier"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-muted px-3 py-1 text-xs font-semibold uppercase tracking-wide text-foreground">{asn.status}</span>
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-foreground hover:bg-muted"
          >
            <Edit2 className="size-3.5" /> Edit
          </button>
          {receipts.length === 0 && (
            <button
              type="button"
              onClick={deleteAsn}
              disabled={busy}
              title="Delete ASN"
              className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              <Trash2 className="size-3.5" />
            </button>
          )}
          {(asn.status === "draft" || asn.status === "expected") && (
            <button
              type="button"
              onClick={checkIn}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
            >
              Check In
              <InboundHelpTooltip guideKey="check_in_asn" variant="light" />
            </button>
          )}
        </div>
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">ASN Lines</h2>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted">
            <Upload className="size-3.5" /> Import CSV
            <InboundHelpTooltip guideKey="import_lines_csv" />
            <input
              ref={fileRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) importCsv(file);
              }}
            />
          </label>
        </div>

        <div className="overflow-hidden rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-2">SKU</th>
                <th className="px-4 py-2">Name</th>
                <th className="px-4 py-2">Expected Qty</th>
                <th className="px-4 py-2">UoM</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lines.length === 0 && (
                <tr><td colSpan={4} className="px-4 py-6 text-center text-muted-foreground">No lines yet. Add one or import a CSV.</td></tr>
              )}
              {lines.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2 font-mono text-foreground">{l.skus?.code}</td>
                  <td className="px-4 py-2 text-foreground">{l.skus?.name}</td>
                  <td className="px-4 py-2 text-foreground">{l.expected_qty}</td>
                  <td className="px-4 py-2 text-muted-foreground">{l.uom_level}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form onSubmit={addLine} className="flex flex-wrap items-end gap-2">
          <div>
            <label className="text-xs text-muted-foreground inline-flex items-center gap-1">
              <span>SKU Code</span>
              <InboundHelpTooltip guideKey="add_line_sku" />
            </label>
            <input
              type="text"
              value={newLine.skuCode}
              onChange={(e) => setNewLine({ ...newLine, skuCode: e.target.value })}
              required
              className="rounded-lg border border-border bg-background px-2 py-1.5 font-mono text-sm text-foreground"
            />
          </div>
          <div>
            <label className="text-xs text-muted-foreground inline-flex items-center gap-1">
              <span>Expected Qty</span>
              <InboundHelpTooltip guideKey="add_line_qty" />
            </label>
            <input
              type="number"
              min={1}
              value={newLine.expectedQty}
              onChange={(e) => setNewLine({ ...newLine, expectedQty: e.target.value })}
              required
              className="w-28 rounded-lg border border-border bg-background px-2 py-1.5 text-sm text-foreground"
            />
          </div>
          <div className="w-32">
            <label className="text-xs text-muted-foreground inline-flex items-center gap-1">
              <span>UoM</span>
              <InboundHelpTooltip guideKey="add_line_uom" />
            </label>
            <SearchableSelect
              value={newLine.uomLevel}
              onChange={(val) => setNewLine({ ...newLine, uomLevel: val })}
              options={[
                { value: "each", label: "each" },
                { value: "inner", label: "inner" },
                { value: "case", label: "case" },
                { value: "pallet", label: "pallet" },
              ]}
              size="sm"
              searchable={false}
            />
          </div>
          <button type="submit" disabled={busy} className="rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-foreground hover:bg-muted disabled:opacity-50">
            Add Line
          </button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
          <span>Receipts</span>
          <InboundHelpTooltip guideKey="receipts_panel" />
        </h2>
        {receipts.length === 0 && <p className="text-sm text-muted-foreground">No receiving has started yet — a floor worker opens one from /floor/receive.</p>}
        {receipts.map((r) => {
          const myLines = receiptLines.filter((rl) => rl.receipt_id === r.id);
          const hasException = myLines.some((rl) => rl.status === "exception");
          return (
            <div key={r.id} className="space-y-2 rounded-xl border border-border p-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-foreground">
                  Receipt opened {new Date(r.opened_at).toLocaleString()}
                </p>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-foreground">{r.status}</span>
                  {r.status === "open" && (
                    <button
                      type="button"
                      onClick={() => closeReceipt(r.id)}
                      disabled={busy || hasException}
                      title={hasException ? "Resolve exception lines first" : undefined}
                      className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
                    >
                      <Download className="size-3.5" /> Close Receipt
                      <InboundHelpTooltip guideKey="close_receipt" variant="light" />
                    </button>
                  )}
                </div>
              </div>
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="py-1">SKU</th>
                    <th className="py-1">Expected</th>
                    <th className="py-1">Received</th>
                    <th className="py-1">Status</th>
                    <th className="py-1" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {myLines.map((rl) => (
                    <tr key={rl.id}>
                      <td className="py-1 font-mono text-foreground">{rl.skus?.code}</td>
                      <td className="py-1 text-foreground">{rl.expected_qty ?? "—"}</td>
                      <td className="py-1 text-foreground">{rl.received_qty}</td>
                      <td className="py-1">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          rl.status === "exception" ? "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300" : "text-muted-foreground"
                        }`}>
                          {rl.status}
                        </span>
                      </td>
                      <td className="py-1 text-right">
                        {rl.status === "exception" && (
                          <button
                            type="button"
                            onClick={() => approveException(rl.id)}
                            disabled={busy}
                            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
                          >
                            Approve
                            <InboundHelpTooltip guideKey="approve_exception" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
      </section>

      <EditAsnModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        asn={editTarget}
        clients={clients}
        facilities={facilities}
        onSuccess={() => router.refresh()}
      />
    </div>
  );
}
