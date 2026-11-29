import { redirect } from "next/navigation";
import { safeId } from "../activity/model";

/**
 * Collaboration is History's second layout now (DEMO-TO-WEB.md slice 9). An old link lands there, with an open line kept.
 * The line is a pair of IDs joined by `~`, so only that shape is carried over.
 */
export default async function Collaboration({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const line = typeof query.line === "string" ? query.line.split("~") : [];
  const kept = line.length === 2 && line.every((part) => safeId(part) !== null) ? `&line=${encodeURIComponent(line.join("~"))}` : "";
  redirect(`/w/${encodeURIComponent(id)}/activity?view=map${kept}`);
}
