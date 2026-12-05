"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Edit2, Trash2 } from "lucide-react";
import { createAsnAction, deleteAsnAction, type AsnListItem } from "../actions";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { InboundHelpTooltip } from "@/components/inbound-help-tooltip";
import { ActionDropdown } from "@/components/ui/action-dropdown";
import { EditAsnModal } from "./edit-asn-modal";

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  expected: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  checked_in: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  receiving: "bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300",
  closed: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  cancelled: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
};

export function InboundClient({
  initialAsns,
  clients,
  facilities,
}: {
  initialAsns: AsnListItem[];
  clients: { id: string; name: string; short_code: string | null }[];
  facilities: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);
  const [editingAsn, setEditingAsn] = useState<AsnListItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    facilityId: facilities[0]?.id || "",
    clientAccountId: clients[0]?.id || "",
    referenceNumber: "",
    carrier: "",
    expectedArrival: "",
  });

  const handleDelete = async (asn: AsnListItem) => {
    if (!confirm(`Are you sure you want to delete ASN ${asn.reference_number}?`)) return;
    const res = await deleteAsnAction(asn.id);
    if (!res.success) {
      toast.error(res.error || "Failed to delete ASN");
      return;
    }
    toast.success("ASN deleted");
    router.refresh();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const res = await createAsnAction(form);
    setSaving(false);
    if (!res.success) {
      setError(res.error || "Failed to create ASN");
      return;
    }
    setShowCreate(false);
    router.push(`/dashboard/inbound/${res.asnId}`);
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm hover:bg-primary-hover"
        >
          <Plus className="size-4" /> New ASN
          <InboundHelpTooltip guideKey="new_asn" variant="light" />
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Reference</th>
              <th className="px-4 py-3">Client</th>
              <th className="px-4 py-3">Facility</th>
              <th className="px-4 py-3">Carrier</th>
              <th className="px-4 py-3">Expected</th>
              <th className="px-4 py-3">
                <span className="inline-flex items-center gap-1">
                  Status
                  <InboundHelpTooltip guideKey="asn_status" />
                </span>
              </th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {initialAsns.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-muted-foreground">
                  No ASNs yet. Create one to get started.
                </td>
              </tr>
            )}
            {initialAsns.map((asn) => (
              <tr key={asn.id} className="hover:bg-muted/30">
                <td className="px-4 py-3">
                  <Link href={`/dashboard/inbound/${asn.id}`} className="font-mono font-semibold text-primary hover:underline">
                    {asn.reference_number}
                  </Link>
                </td>
                <td className="px-4 py-3 text-foreground">{asn.client_accounts?.name || "—"}</td>
                <td className="px-4 py-3 text-foreground">{asn.facilities?.name || "—"}</td>
                <td className="px-4 py-3 text-muted-foreground">{asn.carrier || "—"}</td>
                <td className="px-4 py-3 text-muted-foreground">{asn.expected_arrival || "—"}</td>
                <td className="px-4 py-3">
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[asn.status] || ""}`}>
                    {asn.status.replace("_", " ")}
                  </span>
                </td>
                <td className="px-4 py-3 text-right">
                  <ActionDropdown
                    actions={[
                      {
                        label: "Edit ASN",
                        icon: <Edit2 className="w-4 h-4" />,
                        onClick: () => setEditingAsn(asn),
                      },
                      {
                        label: "Delete ASN",
                        icon: <Trash2 className="w-4 h-4" />,
                        danger: true,
                        onClick: () => handleDelete(asn),
                      },
                    ]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-6 shadow-xl">
            <h2 className="text-lg font-bold text-foreground">New ASN</h2>
            {error && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}
            <form onSubmit={submit} className="space-y-3">
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                  <span>Client</span>
                  <InboundHelpTooltip guideKey="asn_client" />
                </label>
                <SearchableSelect
                  value={form.clientAccountId}
                  onChange={(val) => setForm({ ...form, clientAccountId: val })}
                  options={clients.map((c) => ({ value: c.id, label: c.name }))}
                  placeholder="Select client…"
                  required
                />
              </div>
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                  <span>Facility</span>
                  <InboundHelpTooltip guideKey="asn_facility" />
                </label>
                <SearchableSelect
                  value={form.facilityId}
                  onChange={(val) => setForm({ ...form, facilityId: val })}
                  options={facilities.map((f) => ({ value: f.id, label: f.name }))}
                  placeholder="Select facility…"
                  required
                />
              </div>
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                  <span>Reference Number</span>
                  <InboundHelpTooltip guideKey="asn_reference" />
                </label>
                <input
                  type="text"
                  value={form.referenceNumber}
                  onChange={(e) => setForm({ ...form, referenceNumber: e.target.value })}
                  required
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm text-foreground"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                    <span>Carrier</span>
                    <InboundHelpTooltip guideKey="asn_carrier" />
                  </label>
                  <input
                    type="text"
                    value={form.carrier}
                    onChange={(e) => setForm({ ...form, carrier: e.target.value })}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                    <span>Expected Arrival</span>
                    <InboundHelpTooltip guideKey="asn_expected_arrival" />
                  </label>
                  <input
                    type="date"
                    value={form.expectedArrival}
                    onChange={(e) => setForm({ ...form, expectedArrival: e.target.value })}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
                >
                  {saving ? "Creating…" : "Create ASN"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <EditAsnModal
        isOpen={editingAsn !== null}
        onClose={() => setEditingAsn(null)}
        asn={editingAsn}
        clients={clients}
        facilities={facilities}
        onSuccess={() => router.refresh()}
      />
    </div>
  );
}
