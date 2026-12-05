import { notFound } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { getOrderDetail } from "../actions";
import { OrderDetailClient } from "./components/order-detail-client";

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();

  const { order, lines, holds, allocations, error } = await getOrderDetail(id);
  if (!order || error) notFound();

  const { data: skus } = await supabase
    .from("skus")
    .select("id, code, name, tracking_class")
    .eq("client_account_id", order.client_account_id)
    .eq("status", "active")
    .order("code");

  return (
    <OrderDetailClient
      order={order}
      lines={lines as never}
      holds={holds as never}
      allocations={allocations as never}
      skus={skus || []}
    />
  );
}
