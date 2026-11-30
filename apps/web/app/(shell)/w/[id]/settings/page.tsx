import { loadWorkroom } from "@/lib/workroom";
import { codeSection } from "./code-section";
import { generalSection } from "./general-section";
import { rulesSection } from "./rules-section";
import { settingsSectionOf } from "./settings-model";
import { SettingsSections } from "./settings-sections";

/**
 * A workroom's Settings (2026-11-29, after `apps/demo`'s `settingsPage()`): one Sidebar item where Rules was, with General,
 * Rules and Code and releases behind a header button group, as Ship has. Only the section asked for is rendered, so each
 * spends only its own reads. Everyone in the room sees every section; controls show only where the server's answers say
 * the viewer may use them, and Rust decides every request.
 */
export default async function Settings({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, query] = await Promise.all([params, searchParams ?? Promise.resolve({} as Record<string, string | string[] | undefined>)]);
  const section = settingsSectionOf(query.section);
  const room = await loadWorkroom(id);
  const body = section === "rules" ? await rulesSection(id, room) : section === "code" ? await codeSection(id, room) : await generalSection(id, room);
  return (
    <SettingsSections section={section} description="How this workroom works. Podster enforces these on every request, whatever an agent says.">
      {body}
    </SettingsSections>
  );
}
