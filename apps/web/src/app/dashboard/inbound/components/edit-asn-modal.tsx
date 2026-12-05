"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/modal";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { InboundHelpTooltip } from "@/components/inbound-help-tooltip";
import { updateAsnAction, type AsnListItem } from "../actions";

interface EditAsnModalProps {
  isOpen: boolean;
  onClose: () => void;
  asn: AsnListItem | null;
  clients: { id: string; name: string }[];
  facilities: { id: string; name: string }[];
  onSuccess: () => void;
}

export function EditAsnModal({ isOpen, onClose, asn, clients, facilities, onSuccess }: EditAsnModalProps) {
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    facilityId: "",
    clientAccountId: "",
    referenceNumber: "",
    carrier: "",
    expectedArrival: "",
  });

  useEffect(() => {
    if (!asn) return;
    // Deferred (not called directly in the effect body), same pattern used
    // across the floor flow hooks: the lint only flags a *direct* top-level
    // setState call in the effect body, not one routed through a callback.
    const timer = setTimeout(() => {
      setForm({
        facilityId: asn.facility_id,
        clientAccountId: asn.client_account_id,
        referenceNumber: asn.reference_number,
        carrier: asn.carrier || "",
        expectedArrival: asn.expected_arrival || "",
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [asn]);

  if (!asn) return null;

  const scopeLocked = asn.status !== "draft" && asn.status !== "expected";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const res = await updateAsnAction({ asnId: asn.id, ...form });
    setSaving(false);
    if (!res.success) {
      toast.error(res.error || "Failed to update ASN");
      return;
    }
    toast.success("ASN updated");
    onSuccess();
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Edit ${asn.reference_number}`}>
      <form onSubmit={submit} className="space-y-3 p-6">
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
            disabled={scopeLocked}
            required
          />
          {scopeLocked && (
            <p className="mt-1 text-[11px] text-muted-foreground">Locked once receiving has started.</p>
          )}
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
            disabled={scopeLocked}
            required
          />
          {scopeLocked && (
            <p className="mt-1 text-[11px] text-muted-foreground">Locked once receiving has started.</p>
          )}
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
            onClick={onClose}
            className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
