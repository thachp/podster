import { redirect } from "next/navigation";
import { safeId } from "../activity/model";

/**
 * Artifacts went on 2026-11-29: it held only the room's expected outputs, which the owner said are "no longer a thing". An
 * old link lands on the Board, with the task Sheet it named still open. Only a task ID's shape is carried over.
 */
export default async function Artifacts({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const task = safeId(query.task);
  redirect(`/w/${encodeURIComponent(id)}/tasks?view=board${task ? `&task=${encodeURIComponent(task)}` : ""}`);
}
