"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ButtonGroup } from "@/components/design-system/controls";
import { PageHeader } from "@/components/design-system/layout";
import { SETTINGS_SECTIONS, settingsSectionLabel, type SettingsSection } from "./settings-model";

/**
 * Settings' header and the one section the server rendered. The button group picks a section, and the URL holds it as
 * `?section=`. Unlike Ship, each section is rendered on its own, so a section spends only the reads it spent as its own page
 * before 2026-11-29; switching is a navigation, and the server renders the section asked for.
 */
export function SettingsSections({ section, description, actions = null, children }: { section: SettingsSection; description: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [going, startTransition] = useTransition();
  // Pressed at once, while the server renders it; once it has, the section it rendered is the one shown.
  const [asked, setAsked] = useState<SettingsSection | null>(null);
  const shown = going && asked !== null ? asked : section;
  const pick = (next: SettingsSection) => {
    setAsked(next);
    startTransition(() => router.push(next === "general" ? pathname : `${pathname}?section=${next}`, { scroll: false }));
  };
  return (
    <div className="flex flex-col gap-7">
      <PageHeader title="Settings" description={description} view={<ButtonGroup label="Settings section" items={SETTINGS_SECTIONS} value={shown} onChange={pick} size="lg" />} actions={actions} />
      <div role="region" aria-label={settingsSectionLabel(section)} className="flex min-w-0 flex-col gap-7">
        {children}
      </div>
    </div>
  );
}
