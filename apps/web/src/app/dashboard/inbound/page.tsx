import { createClient } from "@/utils/supabase/server";
import { redirect } from "next/navigation";
import { getActiveWorkspaceContext } from "@/lib/org-context";
import { getAsns } from "./actions";
import { InboundClient } from "./components/inbound-client";

export const metadata = {
  title: "Inbound Receiving | VentoryPoint",
  description: "Advance Shipping Notices, dock check-in, and receiving status.",
};

export default async function InboundPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const context = await getActiveWorkspaceContext();
  if (!context?.activeOrg) redirect("/onboarding");

  const [{ asns }, clientsRes] = await Promise.all([
    getAsns({ organizationId: context.activeOrg.id }),
    supabase.from("client_accounts").select("id, name, short_code").eq("organization_id", context.activeOrg.id).order("name"),
  ]);

  const facilities = (context.facilities || []).map((f) => ({ id: f.id, name: f.name }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl md:text-2xl font-bold tracking-tight text-foreground">Inbound Receiving</h1>
        <p className="text-xs md:text-sm text-muted-foreground mt-1">
          Advance Shipping Notices, dock check-in, and receiving status.
        </p>
      </div>

      <InboundClient initialAsns={asns} clients={clientsRes.data || []} facilities={facilities} />
    </div>
  );
}
