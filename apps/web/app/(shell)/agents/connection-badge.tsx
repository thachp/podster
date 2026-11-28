import { Status, type StatusMeaning } from "@/components/design-system/status";
import { CONNECTION_LABEL, type ConnectionStatus } from "./model";

const MEANING = { active: "done", disconnecting: "building", disconnected: "neutral" } satisfies Record<ConnectionStatus, StatusMeaning>;

export function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  return <Status meaning={MEANING[status]}>{CONNECTION_LABEL[status]}</Status>;
}
