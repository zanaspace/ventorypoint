import { createClient } from "@/utils/supabase/server";
import { redirect } from "next/navigation";
import { getActiveWorkspaceContext } from "@/lib/org-context";
import { getOrders } from "./actions";
import { OrdersClient } from "./components/orders-client";

export const metadata = {
  title: "Orders | VentoryPoint",
  description: "Client orders, holds, and inventory allocation.",
};

export default async function OrdersPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const context = await getActiveWorkspaceContext();
  if (!context?.activeOrg) redirect("/onboarding");

  const [{ orders }, clientsRes] = await Promise.all([
    getOrders({ organizationId: context.activeOrg.id }),
    supabase.from("client_accounts").select("id, name, short_code").eq("organization_id", context.activeOrg.id).order("name"),
  ]);

  const facilities = (context.facilities || []).map((f) => ({ id: f.id, name: f.name }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl md:text-2xl font-bold tracking-tight text-foreground">Orders</h1>
        <p className="text-xs md:text-sm text-muted-foreground mt-1">
          Client orders, holds, and inventory allocation.
        </p>
      </div>

      <OrdersClient initialOrders={orders} clients={clientsRes.data || []} facilities={facilities} />
    </div>
  );
}
