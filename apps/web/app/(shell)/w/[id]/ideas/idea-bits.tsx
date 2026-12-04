import { Status } from "@/components/design-system/status";
import { statusLabel, statusMeaning, type IdeaStatus } from "./model";

/** The demo's `ideaChip`: a new idea needs a triager, and reads as waiting to its sender. Archived ones say so. */
export function IdeaStatusChip({ status, own, archived = false }: { status: IdeaStatus; own: boolean; archived?: boolean }) {
  const label = `${statusLabel(status, own)}${archived ? " · archived" : ""}`;
  const meaning = statusMeaning(status, own);
  return meaning === "needs-you" ? (
    <Status meaning="needs-you" needsYou>
      {label}
    </Status>
  ) : (
    <Status meaning={meaning}>{label}</Status>
  );
}
