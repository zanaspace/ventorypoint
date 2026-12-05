"use client";

import { useMemo, useState, useTransition } from "react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  MonitorSmartphone,
  Pencil,
  Plus,
  Printer,
  ShieldCheck,
  ShieldOff,
  Star,
  Unlock,
} from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { ActionDropdown } from "@/components/ui/action-dropdown";
import { useDeviceId } from "@/lib/device-id";
import {
  deletePrinter,
  registerDevice,
  retireDevice,
  setDeviceStation,
  setRequireDeviceApproval,
  updateDevice,
  upsertPrinter,
} from "../actions";

export interface DeviceRow {
  id: string;
  device_name: string;
  device_type: string;
  facility_id: string | null;
  is_authorized: boolean;
  blocked_at: string | null;
  retired_at: string | null;
  last_active_at: string | null;
  created_at: string;
  station_type: string;
  default_printer_id: string | null;
}

export interface PrinterRow {
  id: string;
  facility_id: string;
  name: string;
  connector_type: "browser_print" | "pdf_only";
  browser_print_name: string | null;
  is_default: boolean;
}

interface FacilityOption {
  id: string;
  name: string;
  code: string;
}

const DEVICE_TYPE_OPTIONS = [
  { value: "browser", label: "Browser workstation" },
  { value: "tablet", label: "Tablet / pick cart" },
  { value: "scanner", label: "Handheld scanner" },
  { value: "kiosk", label: "Kiosk" },
  { value: "printer_station", label: "Pack / print station" },
];

const STATION_TYPE_OPTIONS = [
  { value: "generic", label: "Generic" },
  { value: "receive", label: "Receive" },
  { value: "putaway", label: "Put Away" },
  { value: "pick", label: "Pick" },
  { value: "pack", label: "Pack" },
  { value: "count", label: "Count" },
  { value: "move", label: "Move" },
];

type Status = "pending" | "blocked" | "no_facility" | "approved" | "retired";

function statusOf(d: DeviceRow): Status {
  if (d.retired_at) return "retired";
  if (d.blocked_at) return "blocked";
  if (!d.is_authorized) return "pending";
  if (!d.facility_id) return "no_facility";
  return "approved";
}

const STATUS_ORDER: Record<Status, number> = { pending: 0, blocked: 1, no_facility: 2, approved: 3, retired: 4 };

function StatusBadge({ status }: { status: Status }) {
  const styles: Record<Status, { cls: string; label: string; Icon: typeof Clock }> = {
    pending: { cls: "bg-warning-soft text-warning-text", label: "Waiting for approval", Icon: Clock },
    no_facility: { cls: "bg-warning-soft text-warning-text", label: "No warehouse yet", Icon: AlertTriangle },
    approved: { cls: "bg-success-soft text-success-text", label: "Active", Icon: CheckCircle2 },
    blocked: { cls: "bg-danger-soft text-danger-text", label: "Blocked", Icon: ShieldOff },
    retired: { cls: "bg-muted text-muted-foreground", label: "Retired", Icon: Ban },
  };
  const { cls, label, Icon } = styles[status];
  return (
    <span className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold ${cls}`}>
      <Icon className="size-3.5" strokeWidth={1.75} />
      {label}
    </span>
  );
}

interface EditState {
  mode: "register" | "edit";
  device?: DeviceRow;
  name: string;
  deviceType: string;
  facilityId: string;
  stationType: string;
  defaultPrinterId: string;
}

interface PrinterEditState {
  printerId?: string;
  facilityId: string;
  name: string;
  connectorType: "browser_print" | "pdf_only";
  browserPrintName: string;
  isDefault: boolean;
}

export function DevicesClient({
  devices,
  facilities,
  printers,
  requireApproval,
  canConfigure,
  loadError,
}: {
  devices: DeviceRow[];
  facilities: FacilityOption[];
  printers: PrinterRow[];
  requireApproval: boolean;
  canConfigure: boolean;
  loadError?: string | null;
}) {
  const deviceId = useDeviceId();
  const [editing, setEditing] = useState<EditState | null>(null);
  const [editingPrinter, setEditingPrinter] = useState<PrinterEditState | null>(null);
  const [isPending, startTransition] = useTransition();

  const facilityOptions = facilities.map((f) => ({ value: f.id, label: `${f.name} (${f.code})` }));
  const facilityName = (id: string | null) => {
    const f = facilities.find((x) => x.id === id);
    return f ? `${f.name} (${f.code})` : null;
  };

  const sorted = useMemo(
    () => [...devices].sort((a, b) => STATUS_ORDER[statusOf(a)] - STATUS_ORDER[statusOf(b)]),
    [devices]
  );
  const pendingCount = devices.filter((d) => statusOf(d) === "pending").length;

  function run(action: () => Promise<{ ok: boolean; error?: string }>, success: string, onSuccess?: () => void) {
    startTransition(async () => {
      const res = await action();
      if (res.ok) {
        toast.success(success);
        (onSuccess ?? (() => setEditing(null)))();
      } else {
        toast.error(res.error || "Something went wrong.");
      }
    });
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    if (editing.mode === "register") {
      if (!deviceId) return;
      run(
        () =>
          registerDevice({
            deviceToken: deviceId,
            name: editing.name,
            deviceType: editing.deviceType,
            facilityId: editing.facilityId || null,
          }),
        "This browser is registered as an active device."
      );
    } else if (editing.device) {
      const device = editing.device;
      run(async () => {
        const res = await updateDevice({ deviceId: device.id, name: editing.name, facilityId: editing.facilityId || null });
        if (!res.ok) return res;
        return setDeviceStation({
          deviceId: device.id,
          stationType: editing.stationType,
          defaultPrinterId: editing.defaultPrinterId || null,
        });
      }, "Device updated.");
    }
  }

  function handleRetire(d: DeviceRow) {
    if (!confirm(`Retire "${d.device_name}"? Anyone signed in on it is signed out, and it can't record scans until it's registered again.`)) {
      return;
    }
    run(() => retireDevice(d.id), `${d.device_name} retired.`);
  }

  function handleSavePrinter(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPrinter) return;
    run(
      () =>
        upsertPrinter({
          printerId: editingPrinter.printerId,
          facilityId: editingPrinter.facilityId,
          name: editingPrinter.name,
          connectorType: editingPrinter.connectorType,
          browserPrintName: editingPrinter.browserPrintName || null,
          isDefault: editingPrinter.isDefault,
        }),
      "Printer saved.",
      () => setEditingPrinter(null)
    );
  }

  function handleDeletePrinter(p: PrinterRow) {
    if (!confirm(`Remove printer "${p.name}"? Stations using it as their default will have no printer until reassigned.`)) return;
    run(() => deletePrinter(p.id), `${p.name} removed.`);
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <h1 className="font-heading text-3xl font-medium tracking-tight text-foreground">Devices</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Floor terminals register themselves the first time a worker signs in with their badge. Use this page to rename them,
            change their warehouse, or block one that&apos;s lost or broken.
          </p>
        </div>
        <button
          type="button"
          disabled={!deviceId}
          onClick={() =>
            setEditing({
              mode: "register",
              name: "",
              deviceType: "browser",
              facilityId: facilities[0]?.id ?? "",
              stationType: "generic",
              defaultPrinterId: "",
            })
          }
          className="inline-flex h-10 w-full sm:w-auto items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-45"
        >
          <Plus className="size-4" />
          Register this browser
        </button>
      </div>

      {loadError && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-danger-soft p-4">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger-text" strokeWidth={1.75} />
          <p className="text-sm font-medium text-danger-text">{loadError}</p>
        </div>
      )}

      {canConfigure && (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p id="approval-label" className="text-sm font-semibold text-foreground">Require approval for new terminals</p>
            <p id="approval-desc" className="text-sm text-muted-foreground">
              {requireApproval
                ? "On: a supervisor must approve each new terminal before it can record scans."
                : "Off: workers can scan as soon as they sign in on a new terminal. Turn on for stricter control."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={requireApproval}
            aria-labelledby="approval-label"
            aria-describedby="approval-desc"
            disabled={isPending}
            onClick={() =>
              run(
                () => setRequireDeviceApproval(!requireApproval),
                !requireApproval ? "New terminals now need approval." : "New terminals can scan right away."
              )
            }
            className={`relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-45 ${
              requireApproval ? "bg-brand" : "bg-input"
            }`}
          >
            <span
              className={`absolute left-[3px] top-[3px] size-[18px] rounded-full bg-white shadow transition-transform ${
                requireApproval ? "translate-x-5" : ""
              }`}
            />
          </button>
        </div>
      )}

      {pendingCount > 0 && (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-warning/30 bg-warning-soft p-4">
          <Clock className="mt-0.5 size-5 shrink-0 text-warning-text" strokeWidth={1.75} />
          <div>
            <p className="text-sm font-semibold text-foreground">
              {pendingCount} {pendingCount === 1 ? "device is" : "devices are"} waiting for approval
            </p>
            <p className="text-sm text-muted-foreground">
              Your organization requires approval for new terminals. Check the name shown on the terminal, then approve it.
            </p>
          </div>
        </div>
      )}

      <section className="overflow-hidden rounded-xl border border-border bg-card" aria-labelledby="devices-heading">
        <h2 id="devices-heading" className="sr-only">Registered devices</h2>
        {sorted.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <span className="mx-auto mb-3 grid size-12 place-items-center rounded-xl bg-accent text-brand-text">
              <MonitorSmartphone className="size-6" strokeWidth={1.5} />
            </span>
            <p className="font-heading text-base font-medium text-foreground">No devices yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              Terminals appear here automatically after a worker signs in on them with their badge.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="responsive-table w-full text-left">
              <thead>
                <tr className="border-b border-border bg-surface text-xs font-semibold text-muted-foreground">
                  <th className="px-5 py-3">Device</th>
                  <th className="px-5 py-3">Facility</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Last seen</th>
                  <th className="px-5 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sorted.map((d) => {
                  const status = statusOf(d);
                  const actions = [];
                  if (status === "pending") {
                    actions.push({
                      label: "Approve",
                      icon: <ShieldCheck />,
                      onClick: () => run(() => updateDevice({ deviceId: d.id, isAuthorized: true }), `${d.device_name} approved.`),
                    });
                  }
                  if (status === "blocked") {
                    actions.push({
                      label: "Unblock",
                      icon: <Unlock />,
                      onClick: () => run(() => updateDevice({ deviceId: d.id, isAuthorized: true }), `${d.device_name} unblocked.`),
                    });
                  }
                  if (status !== "retired") {
                    actions.push({
                      label: "Rename / assign facility",
                      icon: <Pencil />,
                      onClick: () =>
                        setEditing({
                          mode: "edit",
                          device: d,
                          name: d.device_name,
                          deviceType: d.device_type,
                          facilityId: d.facility_id ?? "",
                          stationType: d.station_type,
                          defaultPrinterId: d.default_printer_id ?? "",
                        }),
                    });
                    if (status === "approved" || status === "no_facility") {
                      actions.push({
                        label: "Block",
                        icon: <ShieldOff />,
                        onClick: () => run(() => updateDevice({ deviceId: d.id, isAuthorized: false }), `${d.device_name} blocked.`),
                      });
                    }
                    actions.push({ label: "Retire", icon: <Ban />, danger: true, onClick: () => handleRetire(d) });
                  }

                  return (
                    <tr key={d.id} className={status === "retired" ? "opacity-60" : "hover:bg-accent/40"}>
                      <td data-primary className="px-5 py-3">
                        <div className="text-sm font-semibold text-foreground">{d.device_name}</div>
                        <div className="text-xs text-muted-foreground">
                          {DEVICE_TYPE_OPTIONS.find((o) => o.value === d.device_type)?.label ?? d.device_type}
                        </div>
                      </td>
                      <td data-label="Warehouse" className="px-5 py-3 text-sm">
                        {facilityName(d.facility_id) ?? <span className="text-muted-foreground">Not assigned</span>}
                      </td>
                      <td data-label="Status" className="px-5 py-3">
                        <div className="flex flex-col items-end md:items-start">
                          <StatusBadge status={status} />
                          {status === "blocked" && d.blocked_at && (
                            <div className="mt-1 text-xs text-muted-foreground">
                              Blocked {formatDistanceToNow(new Date(d.blocked_at), { addSuffix: true })}
                            </div>
                          )}
                        </div>
                      </td>
                      <td data-label="Last seen" className="px-5 py-3 text-sm text-muted-foreground">
                        {d.last_active_at ? formatDistanceToNow(new Date(d.last_active_at), { addSuffix: true }) : "Never"}
                      </td>
                      <td data-actions className="px-5 py-3 text-right">
                        {actions.length > 0 && <ActionDropdown actions={actions} label={`Actions for ${d.device_name}`} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border border-border bg-card" aria-labelledby="printers-heading">
        <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
          <div>
            <h2 id="printers-heading" className="font-heading text-base font-medium text-foreground">Label printers</h2>
            <p className="text-sm text-muted-foreground">
              Zebra Browser Print connectors or PDF-only fallbacks a station can print labels to.
            </p>
          </div>
          {canConfigure && facilities.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setEditingPrinter({
                  facilityId: facilities[0].id,
                  name: "",
                  connectorType: "browser_print",
                  browserPrintName: "",
                  isDefault: printers.length === 0,
                })
              }
              className="inline-flex h-9 shrink-0 items-center gap-2 rounded-md border border-input px-3 text-sm font-semibold text-foreground transition-colors hover:border-brand hover:bg-brand hover:text-white"
            >
              <Plus className="size-4" />
              Add printer
            </button>
          )}
        </div>
        {printers.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <span className="mx-auto mb-3 grid size-12 place-items-center rounded-xl bg-accent text-brand-text">
              <Printer className="size-6" strokeWidth={1.5} />
            </span>
            <p className="font-heading text-base font-medium text-foreground">No printers yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              Without one, floor stations print labels through the browser&apos;s print dialog as a PDF.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {printers.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    {p.name}
                    {p.is_default && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-semibold text-brand-text">
                        <Star className="size-3" />
                        Default
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {facilityName(p.facility_id) ?? "Unknown facility"} ·{" "}
                    {p.connector_type === "browser_print" ? "Zebra Browser Print" : "PDF fallback only"}
                  </div>
                </div>
                {canConfigure && (
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setEditingPrinter({
                          printerId: p.id,
                          facilityId: p.facility_id,
                          name: p.name,
                          connectorType: p.connector_type,
                          browserPrintName: p.browser_print_name ?? "",
                          isDefault: p.is_default,
                        })
                      }
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs font-semibold text-foreground transition-colors hover:border-brand hover:bg-brand hover:text-white"
                    >
                      <Pencil className="size-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeletePrinter(p)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs font-semibold text-danger-text transition-colors hover:border-destructive hover:bg-danger-soft"
                    >
                      <Ban className="size-3.5" />
                      Remove
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Modal
        isOpen={editingPrinter !== null}
        onClose={() => setEditingPrinter(null)}
        title={editingPrinter?.printerId ? "Edit printer" : "Add printer"}
      >
        {editingPrinter && (
          <form onSubmit={handleSavePrinter} className="flex flex-col gap-4 p-6">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="printer-name" className="text-sm font-semibold text-foreground">Name</label>
              <input
                id="printer-name"
                required
                maxLength={80}
                value={editingPrinter.name}
                onChange={(e) => setEditingPrinter({ ...editingPrinter, name: e.target.value })}
                placeholder="e.g. Dock 3 Zebra"
                className="h-10 rounded-md border border-input bg-card px-3 text-sm text-foreground placeholder:text-gray-500 focus:border-ring focus:outline-none focus:ring-3 focus:ring-ring/20"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span id="printer-facility-label" className="text-sm font-semibold text-foreground">Facility</span>
              <SearchableSelect
                aria-labelledby="printer-facility-label"
                options={facilityOptions}
                value={editingPrinter.facilityId}
                onChange={(v) => setEditingPrinter({ ...editingPrinter, facilityId: v })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span id="printer-connector-label" className="text-sm font-semibold text-foreground">Connector</span>
              <SearchableSelect
                aria-labelledby="printer-connector-label"
                options={[
                  { value: "browser_print", label: "Zebra Browser Print" },
                  { value: "pdf_only", label: "PDF fallback only" },
                ]}
                value={editingPrinter.connectorType}
                onChange={(v) => setEditingPrinter({ ...editingPrinter, connectorType: v as "browser_print" | "pdf_only" })}
              />
            </div>
            {editingPrinter.connectorType === "browser_print" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="printer-bp-name" className="text-sm font-semibold text-foreground">Browser Print device name</label>
                <input
                  id="printer-bp-name"
                  value={editingPrinter.browserPrintName}
                  onChange={(e) => setEditingPrinter({ ...editingPrinter, browserPrintName: e.target.value })}
                  placeholder="Leave blank to use the station's first available printer"
                  className="h-10 rounded-md border border-input bg-card px-3 text-sm text-foreground placeholder:text-gray-500 focus:border-ring focus:outline-none focus:ring-3 focus:ring-ring/20"
                />
              </div>
            )}
            <label className="flex items-center gap-2 text-sm font-medium text-foreground">
              <input
                type="checkbox"
                checked={editingPrinter.isDefault}
                onChange={(e) => setEditingPrinter({ ...editingPrinter, isDefault: e.target.checked })}
                className="size-4 rounded border-input"
              />
              Default printer for this facility
            </label>
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingPrinter(null)}
                className="inline-flex h-10 items-center rounded-md border border-input px-4 text-sm font-semibold text-foreground transition-colors hover:border-brand hover:bg-brand hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPending}
                className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-45"
              >
                {isPending ? "Saving…" : "Save printer"}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.mode === "register" ? "Register this browser" : "Edit device"}
      >
        {editing && (
          <form onSubmit={handleSave} className="flex flex-col gap-4 p-6">
            {editing.mode === "register" && (
              <p className="text-sm text-muted-foreground">
                Use this on the computer or tablet that will run the floor terminal. It is approved immediately.
              </p>
            )}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="device-name" className="text-sm font-semibold text-foreground">Name</label>
              <input
                id="device-name"
                required
                maxLength={80}
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="e.g. Dock 3 terminal"
                className="h-10 rounded-md border border-input bg-card px-3 text-sm text-foreground placeholder:text-gray-500 focus:border-ring focus:outline-none focus:ring-3 focus:ring-ring/20"
              />
            </div>
            {editing.mode === "register" && (
              <div className="flex flex-col gap-1.5">
                <span id="device-type-label" className="text-sm font-semibold text-foreground">Type</span>
                <SearchableSelect
                  aria-labelledby="device-type-label"
                  options={DEVICE_TYPE_OPTIONS}
                  value={editing.deviceType}
                  onChange={(v) => setEditing({ ...editing, deviceType: v })}
                />
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <span id="device-facility-label" className="text-sm font-semibold text-foreground">Facility</span>
              <SearchableSelect
                aria-labelledby="device-facility-label"
                placeholder="Select a facility"
                options={facilityOptions}
                value={editing.facilityId}
                onChange={(v) => setEditing({ ...editing, facilityId: v })}
              />
              <span className="text-xs text-muted-foreground">Scans from this device are recorded against this facility.</span>
            </div>
            {editing.mode === "edit" && (
              <>
                <div className="flex flex-col gap-1.5">
                  <span id="station-type-label" className="text-sm font-semibold text-foreground">Station type</span>
                  <SearchableSelect
                    aria-labelledby="station-type-label"
                    options={STATION_TYPE_OPTIONS}
                    value={editing.stationType}
                    onChange={(v) => setEditing({ ...editing, stationType: v })}
                  />
                  <span className="text-xs text-muted-foreground">Which floor flow this terminal is set up for in the /floor workspace.</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <span id="device-printer-label" className="text-sm font-semibold text-foreground">Default printer</span>
                  <SearchableSelect
                    aria-labelledby="device-printer-label"
                    placeholder="No printer"
                    options={[
                      { value: "", label: "No printer" },
                      ...printers
                        .filter((p) => p.facility_id === editing.facilityId)
                        .map((p) => ({ value: p.id, label: `${p.name} (${p.connector_type === "browser_print" ? "Zebra" : "PDF"})` })),
                    ]}
                    value={editing.defaultPrinterId}
                    onChange={(v) => setEditing({ ...editing, defaultPrinterId: v })}
                  />
                </div>
              </>
            )}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="inline-flex h-10 items-center rounded-md border border-input px-4 text-sm font-semibold text-foreground transition-colors hover:border-brand hover:bg-brand hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPending}
                className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-45"
              >
                {isPending ? "Saving…" : editing.mode === "register" ? "Register device" : "Save changes"}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
