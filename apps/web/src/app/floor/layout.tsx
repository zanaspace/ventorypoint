import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getFloorWorkerSession } from "@/app/floor-login/actions";
import { getFloorStation } from "./actions";
import { FloorShell } from "@/components/floor/floor-shell";

export default async function FloorLayout({ children }: { children: ReactNode }) {
  const session = await getFloorWorkerSession();
  if (!session) redirect("/floor-login");

  if (!session.device || !session.device.is_authorized || session.device.is_blocked || !session.device.facility_id) {
    redirect("/floor-login");
  }

  const stationResult = await getFloorStation();
  const station = stationResult.ok ? stationResult.data : null;
  if (!stationResult.ok && stationResult.code === "session_invalid") {
    redirect("/floor-login");
  }

  return (
    <FloorShell session={session} station={station}>
      {children}
    </FloorShell>
  );
}
