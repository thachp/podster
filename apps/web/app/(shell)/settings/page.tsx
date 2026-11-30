import { moved } from "./moved";

export default function Settings({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return moved("/settings", searchParams);
}
