import { Inbox, PackagePlus, ListChecks, PackageCheck, ClipboardList, ArrowLeftRight, Search } from "lucide-react";
import { TaskTile } from "@/components/floor/task-tile";

export default function FloorHomePage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="mb-1 text-xl font-bold text-white">Floor Tasks</h1>
      <p className="mb-6 text-sm text-gray-400">Pick a task to begin.</p>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <TaskTile href="/floor/move" icon={<ArrowLeftRight className="size-7" />} label="Move" />
        <TaskTile href="/floor/where-is-it" icon={<Search className="size-7" />} label="Where Is It" />
        <TaskTile href="#" icon={<Inbox className="size-7" />} label="Receive" disabled disabledHint="Sprint 07" />
        <TaskTile href="#" icon={<PackagePlus className="size-7" />} label="Put Away" disabled disabledHint="Sprint 07" />
        <TaskTile href="#" icon={<ListChecks className="size-7" />} label="Pick" disabled disabledHint="Sprint 09" />
        <TaskTile href="#" icon={<PackageCheck className="size-7" />} label="Pack" disabled disabledHint="Sprint 10" />
        <TaskTile href="#" icon={<ClipboardList className="size-7" />} label="Count" disabled disabledHint="Sprint 11" />
      </div>
    </div>
  );
}
