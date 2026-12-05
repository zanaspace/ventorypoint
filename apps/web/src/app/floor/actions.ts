"use server";

import { cookies } from "next/headers";
import { createClient } from "@/utils/supabase/server";

// Same opaque-token cookie as /floor-login; the floor workspace is a
// continuation of that session, never a separate login.
const SESSION_COOKIE = "vp_floor_session";

async function getSessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export interface FloorStation {
  device_id: string;
  device_name: string;
  station_type: string;
  facility_id: string | null;
  facility_name: string | null;
  is_authorized: boolean;
  is_blocked: boolean;
  printer: { id: string; name: string; connector_type: "browser_print" | "pdf_only"; browser_print_name: string | null } | null;
  active_notice: { id: string; version: number; body: string } | null;
}

export type FloorRpcResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

function toError(error: { message: string; hint?: string | null }): { ok: false; code: string; message: string } {
  return { ok: false, code: error.hint || "error", message: error.message };
}

export async function getFloorStation(): Promise<FloorRpcResult<FloorStation | null>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_get_station", { p_session_token: token });
  if (error) return toError(error);
  return { ok: true, data: (data as FloorStation | null) ?? null };
}

export async function acknowledgeMonitoringNotice(noticeId: string): Promise<FloorRpcResult<{ success: true }>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_acknowledge_monitoring_notice", {
    p_session_token: token,
    p_notice_id: noticeId,
  });
  if (error) return toError(error);
  return { ok: true, data: data as { success: true } };
}

export interface MoveInventoryInput {
  idempotencyKey: string;
  fromLocationId: string;
  fromContainerId?: string | null;
  toLocationId: string;
  toContainerId?: string | null;
  skuId: string;
  lotId?: string | null;
  serialId?: string | null;
  quantity: number;
  facilityId?: string | null;
  notes?: string | null;
}

export interface MoveResult {
  success: boolean;
  status: "created" | "duplicate";
  event_id: string;
  quantity_moved?: number;
  from_location_id?: string;
  to_location_id?: string;
}

export async function floorMoveInventory(input: MoveInventoryInput): Promise<FloorRpcResult<MoveResult>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_move_inventory", {
    p_session_token: token,
    p_idempotency_key: input.idempotencyKey,
    p_from_location_id: input.fromLocationId,
    p_from_container_id: input.fromContainerId ?? null,
    p_to_location_id: input.toLocationId,
    p_to_container_id: input.toContainerId ?? null,
    p_sku_id: input.skuId,
    p_lot_id: input.lotId ?? null,
    p_serial_id: input.serialId ?? null,
    p_quantity: input.quantity,
    p_facility_id: input.facilityId ?? null,
    p_notes: input.notes ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: data as MoveResult };
}

export interface MoveContainerInput {
  idempotencyKey: string;
  lpn: string;
  toLocationId: string;
  toParentContainerId?: string | null;
  facilityId?: string | null;
  notes?: string | null;
}

export async function floorMoveContainer(input: MoveContainerInput): Promise<FloorRpcResult<MoveResult>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_move_container", {
    p_session_token: token,
    p_idempotency_key: input.idempotencyKey,
    p_lpn: input.lpn,
    p_to_location_id: input.toLocationId,
    p_to_parent_container_id: input.toParentContainerId ?? null,
    p_facility_id: input.facilityId ?? null,
    p_notes: input.notes ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: data as MoveResult };
}

export interface WhereIsItMatch {
  balance_id: string;
  balance_status: string;
  on_hand_qty: number;
  allocated_qty: number;
  location_id: string;
  location_code: string;
  location_barcode: string;
  location_path: string;
  location_type: string;
  container_id: string | null;
  container_lpn: string | null;
  sku_id: string;
  sku_code: string;
  sku_name: string;
  tracking_class: string;
  sku_images: string[] | null;
  client_id: string;
  client_name: string;
  lot_id: string | null;
  lot_number: string | null;
  expiry_date: string | null;
  expiry_status: string | null;
  serial_id: string | null;
  serial_number: string | null;
}

export async function floorWhereIsIt(query: string, facilityId?: string | null): Promise<FloorRpcResult<WhereIsItMatch[]>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_where_is_it", {
    p_session_token: token,
    p_query: query,
    p_facility_id: facilityId ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: (data as WhereIsItMatch[]) ?? [] };
}

export interface ResolvedLocation {
  id: string;
  full_code: string;
  barcode: string | null;
  human_path: string | null;
  location_type: string;
}

/** Resolves a scanned code to a location, even an empty one (floorWhereIsIt only surfaces stocked locations). */
export async function floorResolveLocation(code: string, facilityId?: string | null): Promise<FloorRpcResult<ResolvedLocation | null>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_resolve_location", {
    p_session_token: token,
    p_code: code,
    p_facility_id: facilityId ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: (data as ResolvedLocation | null) ?? null };
}

// ---------------------------------------------------------------------------
// Sprint 7: Inbound Receiving & Putaway
// ---------------------------------------------------------------------------

export interface ResolvedSku {
  sku_id: string;
  client_account_id: string;
  client_name: string;
  sku_code: string;
  sku_name: string;
  uom_level: "each" | "inner" | "case" | "pallet";
  uom_name: string;
  conversion_factor: number;
  tracking_class: "non_unique" | "lot" | "serial" | "lot_serial";
  serial_source: "manufacturer" | "generated" | null;
  serial_capture_point: "receipt" | "shipment" | "both" | null;
  rotation_rule: string;
  expiry_required: boolean;
  shelf_life_days: number | null;
  min_shelf_life_receipt_days: number | null;
  temperature_class: string;
}

/** Resolves a scanned barcode or SKU code, even for a SKU never received before (floorWhereIsIt only finds stocked items). */
export async function floorResolveSku(code: string, clientAccountId?: string | null): Promise<FloorRpcResult<ResolvedSku | null>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_resolve_sku", {
    p_session_token: token,
    p_code: code,
    p_client_account_id: clientAccountId ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: (data as ResolvedSku | null) ?? null };
}

export interface OpenAsn {
  id: string;
  reference_number: string;
  carrier: string | null;
  expected_arrival: string | null;
  status: "checked_in" | "receiving";
  client_name: string;
  line_count: number;
}

export async function floorListOpenAsns(facilityId?: string | null): Promise<FloorRpcResult<OpenAsn[]>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_list_open_asns", {
    p_session_token: token,
    p_facility_id: facilityId ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: (data as OpenAsn[]) ?? [] };
}

export interface OpenReceiptResult {
  success: boolean;
  receipt_id: string;
  facility_id: string;
  asn_id: string | null;
}

export async function floorOpenReceipt(asnId?: string | null, facilityId?: string | null): Promise<FloorRpcResult<OpenReceiptResult>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_open_receipt", {
    p_session_token: token,
    p_facility_id: facilityId ?? null,
    p_asn_id: asnId ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: data as OpenReceiptResult };
}

export interface ReceiveLineInput {
  idempotencyKey: string;
  receiptId: string;
  skuId: string;
  locationId: string;
  quantity: number;
  uomLevel?: "each" | "inner" | "case" | "pallet";
  lotNumber?: string | null;
  mfgDate?: string | null;
  expiryDate?: string | null;
  serialNumbers?: string[] | null;
  containerType?: "pallet" | "case" | "tote" | "cart" | null;
  notes?: string | null;
}

export interface ReceiveLineResult {
  success: boolean;
  status: "created" | "duplicate";
  event_id: string;
  receipt_line_id?: string;
  receipt_line_status?: "open" | "exception" | "closed";
  putaway_task_id?: string;
  container_id?: string | null;
  lpn?: string | null;
  quantity_received_each?: number;
}

export async function floorReceiveLine(input: ReceiveLineInput): Promise<FloorRpcResult<ReceiveLineResult>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_receive_line", {
    p_session_token: token,
    p_idempotency_key: input.idempotencyKey,
    p_receipt_id: input.receiptId,
    p_sku_id: input.skuId,
    p_location_id: input.locationId,
    p_quantity: input.quantity,
    p_uom_level: input.uomLevel ?? "each",
    p_lot_number: input.lotNumber ?? null,
    p_mfg_date: input.mfgDate ?? null,
    p_expiry_date: input.expiryDate ?? null,
    p_serial_numbers: input.serialNumbers ?? null,
    p_container_type: input.containerType ?? null,
    p_notes: input.notes ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: data as ReceiveLineResult };
}

export interface PendingPutawayTask {
  id: string;
  sku_id: string;
  sku_code: string;
  sku_name: string;
  lot_id: string | null;
  lot_number: string | null;
  container_id: string | null;
  lpn: string | null;
  quantity: number;
  from_location_id: string;
  from_location_code: string;
  created_at: string;
}

export async function floorListPendingPutaway(facilityId?: string | null): Promise<FloorRpcResult<PendingPutawayTask[]>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_list_pending_putaway", {
    p_session_token: token,
    p_facility_id: facilityId ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: (data as PendingPutawayTask[]) ?? [] };
}

export interface PutawaySuggestion {
  success: boolean;
  suggested_location_id: string | null;
  full_code?: string;
  human_path?: string;
  reason: string;
}

export async function floorPutawaySuggest(putawayTaskId: string): Promise<FloorRpcResult<PutawaySuggestion>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_putaway_suggest", {
    p_session_token: token,
    p_putaway_task_id: putawayTaskId,
  });
  if (error) return toError(error);
  return { ok: true, data: data as PutawaySuggestion };
}

export interface PutawayCompleteResult {
  success: boolean;
  status: "created" | "duplicate";
  event_id: string;
}

export async function floorPutawayComplete(
  idempotencyKey: string,
  putawayTaskId: string,
  actualLocationId: string,
  notes?: string | null
): Promise<FloorRpcResult<PutawayCompleteResult>> {
  const token = await getSessionToken();
  if (!token) return { ok: false, code: "session_invalid", message: "Sign in with your badge to continue." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("floor_putaway_complete", {
    p_session_token: token,
    p_idempotency_key: idempotencyKey,
    p_putaway_task_id: putawayTaskId,
    p_actual_location_id: actualLocationId,
    p_notes: notes ?? null,
  });
  if (error) return toError(error);
  return { ok: true, data: data as PutawayCompleteResult };
}
