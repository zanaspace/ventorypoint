"use server";

import { createClient } from "@/utils/supabase/server";
import { revalidatePath } from "next/cache";
import { getActiveWorkspaceContext } from "@/lib/org-context";

export interface AsnListItem {
  id: string;
  reference_number: string;
  carrier: string | null;
  expected_arrival: string | null;
  status: string;
  facility_id: string;
  client_account_id: string;
  client_accounts: { name: string } | null;
  facilities: { name: string } | null;
}

export async function getAsns(params: { organizationId?: string; status?: string } = {}) {
  const supabase = await createClient();
  const orgId = params.organizationId || (await getActiveWorkspaceContext())?.activeOrg?.id;
  if (!orgId) return { asns: [] as AsnListItem[], error: "No active organization" };

  let query = supabase
    .from("asns")
    .select("id, reference_number, carrier, expected_arrival, status, facility_id, client_account_id, client_accounts(name), facilities(name)")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false });

  if (params.status) query = query.eq("status", params.status);

  const { data, error } = await query;
  if (error) return { asns: [], error: error.message };
  return { asns: (data as unknown as AsnListItem[]) ?? [], error: null };
}

export async function createAsnAction(payload: {
  facilityId: string;
  clientAccountId: string;
  referenceNumber: string;
  carrier?: string;
  expectedArrival?: string;
  notes?: string;
}) {
  const supabase = await createClient();
  const orgId = (await getActiveWorkspaceContext())?.activeOrg?.id;
  if (!orgId) return { success: false, error: "No active organization" };

  const { data, error } = await supabase
    .from("asns")
    .insert({
      organization_id: orgId,
      facility_id: payload.facilityId,
      client_account_id: payload.clientAccountId,
      reference_number: payload.referenceNumber.trim(),
      carrier: payload.carrier || null,
      expected_arrival: payload.expectedArrival || null,
      notes: payload.notes || null,
      status: "expected",
    })
    .select("id")
    .single();

  if (error) return { success: false, error: error.message };
  revalidatePath("/dashboard/inbound");
  return { success: true, asnId: data.id };
}

export async function updateAsnAction(payload: {
  asnId: string;
  facilityId?: string;
  clientAccountId?: string;
  referenceNumber: string;
  carrier?: string;
  expectedArrival?: string;
  notes?: string;
}) {
  const supabase = await createClient();

  const { data: existing, error: fetchError } = await supabase
    .from("asns")
    .select("status")
    .eq("id", payload.asnId)
    .single();
  if (fetchError || !existing) return { success: false, error: fetchError?.message || "ASN not found" };

  const update: Record<string, unknown> = {
    reference_number: payload.referenceNumber.trim(),
    carrier: payload.carrier || null,
    expected_arrival: payload.expectedArrival || null,
    notes: payload.notes || null,
    updated_at: new Date().toISOString(),
  };

  // Client/facility determine SKU scoping and which floor workers see this ASN,
  // so they're only safe to change before the dock has started checking it in.
  const canEditScope = existing.status === "draft" || existing.status === "expected";
  if (canEditScope) {
    if (payload.facilityId) update.facility_id = payload.facilityId;
    if (payload.clientAccountId) update.client_account_id = payload.clientAccountId;
  }

  const { error } = await supabase.from("asns").update(update).eq("id", payload.asnId);
  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/inbound/${payload.asnId}`);
  revalidatePath("/dashboard/inbound");
  return { success: true };
}

export async function deleteAsnAction(asnId: string) {
  const supabase = await createClient();

  const { count, error: countError } = await supabase
    .from("receipts")
    .select("id", { count: "exact", head: true })
    .eq("asn_id", asnId);
  if (countError) return { success: false, error: countError.message };
  if ((count ?? 0) > 0) {
    return {
      success: false,
      error: "Can't delete — receiving has already started against this ASN. Cancel it instead of deleting it.",
    };
  }

  const { error } = await supabase.from("asns").delete().eq("id", asnId);
  if (error) return { success: false, error: error.message };
  revalidatePath("/dashboard/inbound");
  return { success: true };
}

export async function checkInAsnAction(asnId: string) {
  const supabase = await createClient();
  const { error } = await supabase.from("asns").update({ status: "checked_in", updated_at: new Date().toISOString() }).eq("id", asnId);
  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/inbound/${asnId}`);
  revalidatePath("/dashboard/inbound");
  return { success: true };
}

export async function getAsnDetail(asnId: string) {
  const supabase = await createClient();

  const [{ data: asn, error: asnError }, { data: lines, error: linesError }, { data: receipts, error: receiptsError }] = await Promise.all([
    supabase.from("asns").select("*, client_accounts(name, short_code), facilities(name)").eq("id", asnId).single(),
    supabase.from("asn_lines").select("id, sku_id, expected_qty, uom_level, notes, skus(code, name)").eq("asn_id", asnId).order("created_at"),
    supabase.from("receipts").select("*").eq("asn_id", asnId).order("opened_at", { ascending: false }),
  ]);

  if (asnError) return { asn: null, lines: [], receipts: [], receiptLines: [], error: asnError.message };

  const receiptIds = (receipts ?? []).map((r) => r.id);
  let receiptLines: Array<Record<string, unknown>> = [];
  if (receiptIds.length > 0) {
    const { data } = await supabase
      .from("receipt_lines")
      .select("*, skus(code, name)")
      .in("receipt_id", receiptIds)
      .order("created_at");
    receiptLines = data ?? [];
  }

  return {
    asn,
    lines: lines ?? [],
    receipts: receipts ?? [],
    receiptLines,
    error: linesError?.message || receiptsError?.message || null,
  };
}

export interface AsnLineImportRow {
  sku_code: string;
  expected_qty: number;
  uom_level: "each" | "inner" | "case" | "pallet";
}

function parseAsnLinesCsv(csvText: string): { rows: AsnLineImportRow[]; errors: { row: number; reason: string }[] } {
  const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors: { row: number; reason: string }[] = [];
  if (lines.length < 2) {
    return { rows: [], errors: [{ row: 1, reason: "CSV must contain a header row and at least one data row" }] };
  }
  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const codeIdx = headers.findIndex((h) => ["sku_code", "sku", "code"].includes(h));
  const qtyIdx = headers.findIndex((h) => ["expected_qty", "qty", "quantity"].includes(h));
  const uomIdx = headers.findIndex((h) => ["uom_level", "uom", "unit"].includes(h));
  if (codeIdx === -1 || qtyIdx === -1) {
    return { rows: [], errors: [{ row: 1, reason: "CSV must have sku_code and expected_qty columns" }] };
  }

  const rows: AsnLineImportRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim().replace(/^["']|["']$/g, ""));
    const sku_code = cols[codeIdx];
    const qty = parseFloat(cols[qtyIdx]);
    const uom = (uomIdx >= 0 ? cols[uomIdx] : "each") || "each";
    if (!sku_code) {
      errors.push({ row: i + 1, reason: "Missing sku_code" });
      continue;
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      errors.push({ row: i + 1, reason: `Invalid expected_qty "${cols[qtyIdx]}"` });
      continue;
    }
    if (!["each", "inner", "case", "pallet"].includes(uom)) {
      errors.push({ row: i + 1, reason: `Invalid uom_level "${uom}"` });
      continue;
    }
    rows.push({ sku_code, expected_qty: qty, uom_level: uom as AsnLineImportRow["uom_level"] });
  }
  return { rows, errors };
}

export async function importAsnLinesCsvAction(asnId: string, clientAccountId: string, csvText: string) {
  const supabase = await createClient();
  const { rows, errors } = parseAsnLinesCsv(csvText);
  const insertErrors = [...errors];
  let created = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const { data: sku, error: skuError } = await supabase
      .from("skus")
      .select("id")
      .eq("client_account_id", clientAccountId)
      .eq("code", row.sku_code)
      .maybeSingle();

    if (skuError || !sku) {
      insertErrors.push({ row: i + 2, reason: `SKU "${row.sku_code}" not found for this client` });
      continue;
    }

    const { error: insertError } = await supabase.from("asn_lines").insert({
      asn_id: asnId,
      sku_id: sku.id,
      expected_qty: row.expected_qty,
      uom_level: row.uom_level,
    });

    if (insertError) {
      insertErrors.push({ row: i + 2, reason: insertError.message });
      continue;
    }
    created++;
  }

  revalidatePath(`/dashboard/inbound/${asnId}`);
  return { success: insertErrors.length === 0, created, errors: insertErrors, totalRows: rows.length + errors.length };
}

export async function resolveSkuByCodeAction(clientAccountId: string, code: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("skus")
    .select("id, code, name")
    .eq("client_account_id", clientAccountId)
    .eq("code", code.trim())
    .maybeSingle();
  if (error || !data) return { success: false as const, error: `SKU "${code}" not found for this client` };
  return { success: true as const, sku: data };
}

export async function addAsnLineAction(payload: { asnId: string; skuId: string; expectedQty: number; uomLevel: string; notes?: string }) {
  const supabase = await createClient();
  const { error } = await supabase.from("asn_lines").insert({
    asn_id: payload.asnId,
    sku_id: payload.skuId,
    expected_qty: payload.expectedQty,
    uom_level: payload.uomLevel,
    notes: payload.notes || null,
  });
  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/inbound/${payload.asnId}`);
  return { success: true };
}

export async function closeReceiptAction(receiptId: string, asnId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not signed in" };

  const { data, error } = await supabase.rpc("close_receipt", {
    p_receipt_id: receiptId,
    p_closed_by: user.id,
    p_role: "supervisor",
  });

  if (error) return { success: false, error: error.message, hint: (error as { hint?: string }).hint };
  revalidatePath(`/dashboard/inbound/${asnId}`);
  return { success: true, data };
}

export async function approveReceiptExceptionAction(receiptLineId: string, asnId: string, notes?: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not signed in" };

  const { error } = await supabase.rpc("approve_receipt_exception", {
    p_receipt_line_id: receiptLineId,
    p_reviewer_id: user.id,
    p_role: "supervisor",
    p_notes: notes || null,
  });

  if (error) return { success: false, error: error.message };
  revalidatePath(`/dashboard/inbound/${asnId}`);
  return { success: true };
}
