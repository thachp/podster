import { redirect } from "next/navigation";
import { settingsHref } from "../../settings/settings-model";

/** Code and releases moved from Team into the room's Settings on 2026-11-29, as the demo has it. An old link lands there. */
export default async function CodeAndReleases({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(settingsHref(id, "code"));
}
