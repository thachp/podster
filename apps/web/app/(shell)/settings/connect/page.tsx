import { moved } from "../moved";

/** Moved to its own page (issue 740). */
export default function ConnectMoved({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return moved("/settings/connect", searchParams);
}
