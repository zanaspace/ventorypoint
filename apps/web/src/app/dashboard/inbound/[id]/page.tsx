import { notFound } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { getActiveWorkspaceContext } from "@/lib/org-context";
import { getAsnDetail } from "../actions";
import { AsnDetailClient } from "./components/asn-detail-client";

export default async function AsnDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const context = await getActiveWorkspaceContext();

  const [{ asn, lines, receipts, receiptLines }, clientsRes] = await Promise.all([
    getAsnDetail(id),
    context?.activeOrg
      ? supabase.from("client_accounts").select("id, name").eq("organization_id", context.activeOrg.id).order("name")
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ]);
  if (!asn) notFound();

  const facilities = (context?.facilities || []).map((f) => ({ id: f.id, name: f.name }));

  return (
    <AsnDetailClient
      asn={asn}
      lines={lines as never}
      receipts={receipts as never}
      receiptLines={receiptLines as never}
      clients={clientsRes.data || []}
      facilities={facilities}
    />
  );
}
