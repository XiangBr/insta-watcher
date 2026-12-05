import { requireSession } from "@/lib/dal";
import { ScheduleView } from "./schedule-view";

export default async function SchedulePage() {
  await requireSession();
  return <ScheduleView />;
}
