import { moved } from "../moved";

/** Moved to its own page (issue 740). */
export default function NotificationsMoved({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return moved("/settings/notifications", searchParams);
}
