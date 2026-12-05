"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Plus, ShieldAlert, Lock, Unlock, PackageCheck, Undo2 } from "lucide-react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Modal } from "@/components/ui/modal";
import { OrderHelpTooltip } from "@/components/order-help-tooltip";
import {
  addOrderLineAction,
  validateOrderAction,
  placeOrderHoldAction,
  releaseOrderHoldAction,
  allocateOrderAction,
  releaseAllocationAction,
} from "../../actions";

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  validated: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  held: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  allocated: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  partially_allocated: "bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300",
  cancelled: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
  fulfilled: "bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300",
  open: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  short: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  active: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  released: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
};

interface OrderLine {
  id: string;
  sku_id: string;
  requested_qty: number;
  allocated_qty: number;
  uom_level: string;
  status: string;
  skus: { code: string; name: string; tracking_class: string; rotation_rule: string } | null;
}

interface OrderHold {
  id: string;
  hold_type: string;
  reason: string;
  status: string;
  placed_at: string;
  released_at: string | null;
  notes: string | null;
}

interface AllocationRow {
  id: string;
  order_line_id: string;
  quantity: number;
  status: string;
  lots: { lot_number: string; expiry_date: string | null } | null;
  serials: { serial_number: string } | null;
  inventory_balances: { location_id: string; locations: { full_code: string } | null } | null;
}

interface SkuOption {
  id: string;
  code: string;
  name: string;
  tracking_class: string;
}

export function OrderDetailClient({
  order,
  lines,
  holds,
  allocations,
  skus,
}: {
  order: {
    id: string;
    order_number: string;
    status: string;
    requested_ship_date: string | null;
    notes: string | null;
    client_accounts: { name: string; short_code: string } | null;
    facilities: { name: string } | null;
  };
  lines: OrderLine[];
  holds: OrderHold[];
  allocations: AllocationRow[];
  skus: SkuOption[];
}) {
  const router = useRouter();
  const [showAddLine, setShowAddLine] = useState(false);
  const [showHoldModal, setShowHoldModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [lineForm, setLineForm] = useState({ skuId: skus[0]?.id || "", qty: "", uom: "each" });
  const [holdForm, setHoldForm] = useState({ holdType: "manual", reason: "", notes: "" });

  const activeHold = holds.find((h) => h.status === "active");
  const canAddLines = order.status === "draft";
  const canValidate = order.status === "draft";
  const canAllocate = (order.status === "validated" || order.status === "partially_allocated") && !activeHold;
  const canHold = order.status !== "cancelled" && order.status !== "fulfilled";

  const allocationsByLine = new Map<string, AllocationRow[]>();
  for (const a of allocations) {
    if (a.status !== "active") continue;
    const list = allocationsByLine.get(a.order_line_id) || [];
    list.push(a);
    allocationsByLine.set(a.order_line_id, list);
  }

  const handleAddLine = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = parseFloat(lineForm.qty);
    if (!lineForm.skuId || !Number.isFinite(qty) || qty <= 0) {
      toast.error("Choose a SKU and enter a quantity greater than zero.");
      return;
    }
    setBusy(true);
    const res = await addOrderLineAction({ orderId: order.id, skuId: lineForm.skuId, requestedQty: qty, uomLevel: lineForm.uom });
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to add line");
      return;
    }
    toast.success("Line added");
    setShowAddLine(false);
    setLineForm({ skuId: skus[0]?.id || "", qty: "", uom: "each" });
    router.refresh();
  };

  const handleValidate = async () => {
    setBusy(true);
    setValidationErrors([]);
    const res = await validateOrderAction(order.id);
    setBusy(false);
    if (!res.success) {
      setValidationErrors(res.errors.length ? res.errors : [res.errors[0] || "Validation failed"]);
      if (res.errors.length === 0) toast.error("Validation failed");
      return;
    }
    toast.success("Order validated");
    router.refresh();
  };

  const handleAllocate = async () => {
    setBusy(true);
    const res = await allocateOrderAction(order.id);
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Allocation failed");
      return;
    }
    toast.success(`Allocation complete — order is now ${String(res.data?.status || "").replace(/_/g, " ")}`);
    router.refresh();
  };

  const handlePlaceHold = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holdForm.reason.trim()) {
      toast.error("A reason is required to place a hold.");
      return;
    }
    setBusy(true);
    const res = await placeOrderHoldAction({ orderId: order.id, holdType: holdForm.holdType, reason: holdForm.reason, notes: holdForm.notes });
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to place hold");
      return;
    }
    toast.success("Hold placed");
    setShowHoldModal(false);
    setHoldForm({ holdType: "manual", reason: "", notes: "" });
    router.refresh();
  };

  const handleReleaseHold = async (holdId: string) => {
    if (!confirm("Release this hold?")) return;
    setBusy(true);
    const res = await releaseOrderHoldAction({ holdId, orderId: order.id });
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to release hold");
      return;
    }
    toast.success("Hold released");
    router.refresh();
  };

  const handleReleaseAllocation = async (lineId: string) => {
    if (!confirm("Release this line's allocation back to available stock?")) return;
    const reason = prompt("Reason for releasing this allocation (optional):") || undefined;
    setBusy(true);
    const res = await releaseAllocationAction({ orderId: order.id, orderLineId: lineId, reason });
    setBusy(false);
    if (!res.success) {
      toast.error(res.error || "Failed to release allocation");
      return;
    }
    toast.success(`Released ${res.data?.released_count ?? ""} allocation(s)`);
    router.refresh();
  };

  return (
    <div className="space-y-6">
      <Link href="/dashboard/orders" className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5" /> Back to Orders
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-foreground font-mono">{order.order_number}</h1>
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[order.status] || ""}`}>
              {order.status.replace(/_/g, " ")}
            </span>
          </div>
          <p className="text-xs md:text-sm text-muted-foreground mt-1">
            {order.client_accounts?.name} · {order.facilities?.name}
            {order.requested_ship_date ? ` · Ship by ${order.requested_ship_date}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canAddLines && (
            <button
              onClick={() => setShowAddLine(true)}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-muted"
            >
              <Plus className="size-3.5" /> Add Line
            </button>
          )}
          {canValidate && (
            <button
              onClick={handleValidate}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
            >
              <PackageCheck className="size-3.5" /> Validate Order
              <OrderHelpTooltip guideKey="validate_order" />
            </button>
          )}
          {canHold && !activeHold && (
            <button
              onClick={() => setShowHoldModal(true)}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-muted"
            >
              <Lock className="size-3.5" /> Place Hold
            </button>
          )}
          {canAllocate && (
            <button
              onClick={handleAllocate}
              disabled={busy}
              className="flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
            >
              <PackageCheck className="size-3.5" /> Allocate
              <OrderHelpTooltip guideKey="allocate_order" variant="light" />
            </button>
          )}
        </div>
      </div>

      {activeHold && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="size-4 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold">Order on hold — {activeHold.hold_type.replace(/_/g, " ")}</p>
              <p className="text-xs mt-0.5">{activeHold.reason}</p>
            </div>
          </div>
          <button
            onClick={() => handleReleaseHold(activeHold.id)}
            disabled={busy}
            className="shrink-0 flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white/60 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-white disabled:opacity-50 dark:bg-amber-900/40 dark:text-amber-200"
          >
            <Unlock className="size-3.5" /> Release Hold
          </button>
        </div>
      )}

      {validationErrors.length > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          <p className="text-sm font-semibold mb-1.5">Order cannot be validated:</p>
          <ul className="list-disc pl-5 text-xs space-y-0.5">
            {validationErrors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">SKU</th>
              <th className="px-4 py-3">Requested</th>
              <th className="px-4 py-3">Allocated</th>
              <th className="px-4 py-3">UoM</th>
              <th className="px-4 py-3">
                <span className="inline-flex items-center gap-1">
                  Status
                  <OrderHelpTooltip guideKey="rotation_rule" />
                </span>
              </th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {lines.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                  No lines yet. Add lines while the order is in draft.
                </td>
              </tr>
            )}
            {lines.map((line) => {
              const lineAllocations = allocationsByLine.get(line.id) || [];
              return (
                <Fragment key={line.id}>
                  <tr className="hover:bg-muted/30">
                    <td className="px-4 py-3">
                      <span className="font-mono font-semibold text-foreground">{line.skus?.code}</span>
                      <span className="block text-xs text-muted-foreground">{line.skus?.name}</span>
                    </td>
                    <td className="px-4 py-3 font-mono text-foreground">{line.requested_qty}</td>
                    <td className="px-4 py-3 font-mono text-foreground">{line.allocated_qty}</td>
                    <td className="px-4 py-3 text-muted-foreground">{line.uom_level}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[line.status] || ""}`}>
                        {line.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {line.allocated_qty > 0 && (
                        <button
                          onClick={() => handleReleaseAllocation(line.id)}
                          disabled={busy}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
                        >
                          <Undo2 className="size-3.5" /> Release
                          <OrderHelpTooltip guideKey="release_allocation" />
                        </button>
                      )}
                    </td>
                  </tr>
                  {lineAllocations.length > 0 && (
                    <tr className="bg-muted/10">
                      <td colSpan={6} className="px-4 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          {lineAllocations.map((a) => (
                            <span
                              key={a.id}
                              className="rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-mono text-muted-foreground"
                            >
                              {a.lots ? `Lot ${a.lots.lot_number}` : a.serials ? `SN ${a.serials.serial_number}` : "Non-unique"}
                              {" · "}
                              {a.inventory_balances?.locations?.full_code || "—"}
                              {" · qty "}
                              {a.quantity}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {holds.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-bold text-foreground">Hold History</h2>
          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Placed</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {holds.map((h) => (
                  <tr key={h.id}>
                    <td className="px-4 py-3 capitalize text-foreground">{h.hold_type}</td>
                    <td className="px-4 py-3 text-muted-foreground">{h.reason}</td>
                    <td className="px-4 py-3 text-muted-foreground">{new Date(h.placed_at).toLocaleString()}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[h.status] || ""}`}>
                        {h.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal isOpen={showAddLine} onClose={() => setShowAddLine(false)} title="Add Order Line" maxWidth="max-w-md">
        <form onSubmit={handleAddLine} className="space-y-3 p-6">
          <div>
            <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
              <span>SKU</span>
              <OrderHelpTooltip guideKey="add_line_sku" />
            </label>
            <SearchableSelect
              value={lineForm.skuId}
              onChange={(val) => setLineForm({ ...lineForm, skuId: val })}
              options={skus.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))}
              placeholder="Select SKU…"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                <span>Quantity</span>
                <OrderHelpTooltip guideKey="add_line_qty" />
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={lineForm.qty}
                onChange={(e) => setLineForm({ ...lineForm, qty: e.target.value })}
                required
                className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>
            <div>
              <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">UoM</label>
              <SearchableSelect
                value={lineForm.uom}
                onChange={(val) => setLineForm({ ...lineForm, uom: val })}
                options={[
                  { value: "each", label: "Each" },
                  { value: "inner", label: "Inner" },
                  { value: "case", label: "Case" },
                  { value: "pallet", label: "Pallet" },
                ]}
                searchable={false}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowAddLine(false)}
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
            >
              {busy ? "Adding…" : "Add Line"}
            </button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={showHoldModal} onClose={() => setShowHoldModal(false)} title="Place Hold" maxWidth="max-w-md">
        <form onSubmit={handlePlaceHold} className="space-y-3 p-6">
          <div>
            <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
              <span>Hold Type</span>
              <OrderHelpTooltip guideKey="hold_type" />
            </label>
            <SearchableSelect
              value={holdForm.holdType}
              onChange={(val) => setHoldForm({ ...holdForm, holdType: val })}
              options={[
                { value: "credit", label: "Credit" },
                { value: "fraud", label: "Fraud" },
                { value: "inventory", label: "Inventory" },
                { value: "manual", label: "Manual" },
                { value: "compliance", label: "Compliance" },
              ]}
              searchable={false}
            />
          </div>
          <div>
            <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
              <span>Reason</span>
              <OrderHelpTooltip guideKey="hold_reason" />
            </label>
            <input
              type="text"
              value={holdForm.reason}
              onChange={(e) => setHoldForm({ ...holdForm, reason: e.target.value })}
              required
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </div>
          <div>
            <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Notes (optional)</label>
            <input
              type="text"
              value={holdForm.notes}
              onChange={(e) => setHoldForm({ ...holdForm, notes: e.target.value })}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowHoldModal(false)}
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
            >
              {busy ? "Placing…" : "Place Hold"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
