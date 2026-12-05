"use server";

import { createClient } from "@/utils/supabase/server";
import { revalidatePath } from "next/cache";
import { getActiveWorkspaceContext } from "@/lib/org-context";

export interface OrderListItem {
  id: string;
  order_number: string;
  status: string;
  requested_ship_date: string | null;
  facility_id: string;
  client_account_id: string;
  created_at: string;
  client_accounts: { name: string } | null;
  facilities: { name: string } | null;
}

export async function getOrders(params: { organizationId?: string; status?: string; clientId?: string; facilityId?: string } = {}) {
  const supabase = await createClient();
  const orgId = params.organizationId || (await getActiveWorkspaceContext())?.activeOrg?.id;
  if (!orgId) return { orders: [] as OrderListItem[], error: "No active organization" };

  let query = supabase
    .from("orders")
    .select("id, order_number, status, requested_ship_date, facility_id, client_account_id, created_at, client_accounts(name), facilities(name)")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false });

  if (params.status) query = query.eq("status", params.status);
  if (params.clientId) query = query.eq("client_account_id", params.clientId);
  if (params.facilityId) query = query.eq("facility_id", params.facilityId);

  const { data, error } = await query;
  if (error) return { orders: [], error: error.message };
  return { orders: (data as unknown as OrderListItem[]) ?? [], error: null };
}

export async function createOrderAction(payload: {
  facilityId: string;
  clientAccountId: string;
  orderNumber: string;
  requestedShipDate?: string;
  notes?: string;
}) {
  const supabase = await createClient();
  const orgId = (await getActiveWorkspaceContext())?.activeOrg?.id;
  if (!orgId) return { success: false, error: "No active organization" };

  const { data, error } = await supabase.rpc("create_order", {
    p_organization_id: orgId,
    p_facility_id: payload.facilityId,
    p_client_account_id: payload.clientAccountId,
    p_order_number: payload.orderNumber.trim(),
    p_requested_ship_date: payload.requestedShipDate || null,
    p_notes: payload.notes || null,
  });

  if (error) return { success: false, error: error.message };
  revalidatePath("/dashboard/orders");
  return { success: true, orderId: data.order_id as string };
}

export async function getOrderDetail(orderId: string) {
  const supabase = await createClient();

  const [{ data: order, error: orderError }, { data: lines, error: linesError }, { data: holds, error: holdsError }] = await Promise.all([
    supabase.from("orders").select("*, client_accounts(name, short_code), facilities(name)").eq("id", orderId).single(),
    supabase.from("order_lines").select("*, skus(code, name, tracking_class, rotation_rule)").eq("order_id", orderId).order("created_at"),
    supabase.from("order_holds").select("*").eq("order_id", orderId).order("placed_at", { ascending: false }),
  ]);

  if (orderError) return { order: null, lines: [], holds: [], allocations: [], error: orderError.message };

  const lineIds = (lines ?? []).map((l) => l.id);
  let allocations: Array<Record<string, unknown>> = [];
  if (lineIds.length > 0) {
    const { data } = await supabase
      .from("allocations")
      .select("*, lots(lot_number, expiry_date), serials(serial_number), inventory_balances(location_id, locations(full_code))")
      .in("order_line_id", lineIds)
      .order("created_at");
    allocations = data ?? [];
  }

  return {
    order,
    lines: lines ?? [],
    holds: holds ?? [],
    allocations,
    error: linesError?.message || holdsError?.message || null,
  };
}

export async function addOrderLineAction(payload: { orderId: string; skuId: string; requestedQty: number; uomLevel: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("add_order_line", {
    p_order_id: payload.orderId,
    p_sku_id: payload.skuId,
    p_requested_qty: payload.requestedQty,
    p_uom_level: payload.uomLevel,
  });

  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/orders/${payload.orderId}`);
  return { success: true, data };
}

export async function validateOrderAction(orderId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("validate_order", { p_order_id: orderId });
  if (error) return { success: false, error: error.message, errors: [] as string[] };
  revalidatePath(`/dashboard/orders/${orderId}`);
  revalidatePath("/dashboard/orders");
  return { success: data.success as boolean, errors: (data.errors as string[]) || [] };
}

export async function placeOrderHoldAction(payload: { orderId: string; holdType: string; reason: string; notes?: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("place_order_hold", {
    p_order_id: payload.orderId,
    p_hold_type: payload.holdType,
    p_reason: payload.reason,
    p_notes: payload.notes || null,
  });

  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/orders/${payload.orderId}`);
  revalidatePath("/dashboard/orders");
  return { success: true, data };
}

export async function releaseOrderHoldAction(payload: { holdId: string; orderId: string; notes?: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("release_order_hold", {
    p_hold_id: payload.holdId,
    p_notes: payload.notes || null,
  });

  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/orders/${payload.orderId}`);
  revalidatePath("/dashboard/orders");
  return { success: true, data };
}

export async function allocateOrderAction(orderId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("allocate_order", { p_order_id: orderId });
  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/orders/${orderId}`);
  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/inventory");
  return { success: true, data };
}

export async function releaseAllocationAction(payload: { orderId: string; orderLineId?: string; reason?: string }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("release_allocation", {
    p_order_id: payload.orderLineId ? null : payload.orderId,
    p_order_line_id: payload.orderLineId || null,
    p_reason: payload.reason || null,
  });

  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/orders/${payload.orderId}`);
  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/inventory");
  return { success: true, data };
}
