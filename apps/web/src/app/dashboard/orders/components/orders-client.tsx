"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { createOrderAction, type OrderListItem } from "../actions";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { OrderHelpTooltip } from "@/components/order-help-tooltip";

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  validated: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  held: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  allocated: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  partially_allocated: "bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300",
  cancelled: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
  fulfilled: "bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300",
};

export function OrdersClient({
  initialOrders,
  clients,
  facilities,
}: {
  initialOrders: OrderListItem[];
  clients: { id: string; name: string; short_code: string | null }[];
  facilities: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [form, setForm] = useState({
    facilityId: facilities[0]?.id || "",
    clientAccountId: clients[0]?.id || "",
    orderNumber: "",
    requestedShipDate: "",
    notes: "",
  });

  const filteredOrders = initialOrders.filter((o) => statusFilter === "all" || o.status === statusFilter);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const res = await createOrderAction(form);
    setSaving(false);
    if (!res.success) {
      setError(res.error || "Failed to create order");
      return;
    }
    toast.success("Order created");
    setShowCreate(false);
    router.push(`/dashboard/orders/${res.orderId}`);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
        <div className="w-full sm:w-48">
          <SearchableSelect
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: "all", label: "All Statuses" },
              { value: "draft", label: "Draft" },
              { value: "validated", label: "Validated" },
              { value: "held", label: "Held" },
              { value: "allocated", label: "Allocated" },
              { value: "partially_allocated", label: "Partially Allocated" },
              { value: "cancelled", label: "Cancelled" },
              { value: "fulfilled", label: "Fulfilled" },
            ]}
            searchable={false}
            size="sm"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm hover:bg-primary-hover"
        >
          <Plus className="size-4" /> New Order
          <OrderHelpTooltip guideKey="new_order" variant="light" />
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3">Order #</th>
              <th className="px-4 py-3">Client</th>
              <th className="px-4 py-3">Facility</th>
              <th className="px-4 py-3">Requested Ship</th>
              <th className="px-4 py-3">
                <span className="inline-flex items-center gap-1">
                  Status
                  <OrderHelpTooltip guideKey="order_status" />
                </span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filteredOrders.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                  No orders yet. Create one to get started.
                </td>
              </tr>
            )}
            {filteredOrders.map((order) => (
              <tr key={order.id} className="hover:bg-muted/30">
                <td className="px-4 py-3">
                  <Link href={`/dashboard/orders/${order.id}`} className="font-mono font-semibold text-primary hover:underline">
                    {order.order_number}
                  </Link>
                </td>
                <td className="px-4 py-3 text-foreground">{order.client_accounts?.name || "—"}</td>
                <td className="px-4 py-3 text-foreground">{order.facilities?.name || "—"}</td>
                <td className="px-4 py-3 text-muted-foreground">{order.requested_ship_date || "—"}</td>
                <td className="px-4 py-3">
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[order.status] || ""}`}>
                    {order.status.replace(/_/g, " ")}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-6 shadow-xl">
            <h2 className="text-lg font-bold text-foreground">New Order</h2>
            {error && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}
            <form onSubmit={submit} className="space-y-3">
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                  <span>Client</span>
                  <OrderHelpTooltip guideKey="order_client" />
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
                  <OrderHelpTooltip guideKey="order_facility" />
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
                  <span>Order Number</span>
                  <OrderHelpTooltip guideKey="order_number" />
                </label>
                <input
                  type="text"
                  value={form.orderNumber}
                  onChange={(e) => setForm({ ...form, orderNumber: e.target.value })}
                  required
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm text-foreground"
                />
              </div>
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground inline-flex items-center gap-1">
                  <span>Requested Ship Date</span>
                  <OrderHelpTooltip guideKey="requested_ship_date" />
                </label>
                <input
                  type="date"
                  value={form.requestedShipDate}
                  onChange={(e) => setForm({ ...form, requestedShipDate: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                />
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
                  {saving ? "Creating…" : "Create Order"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
