"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { ButtonGroup } from "@/components/design-system/controls";
import { PageHeader } from "@/components/design-system/layout";
import { hrefWithChanges } from "../tasks/task-views";
import { sectionOf, SHIP_SECTIONS, type ShipSection } from "./ship-model";

/**
 * Ship's header and its three sections (DEMO-TO-WEB.md slice 7). The button group in the header picks one, and the URL holds
 * it as `?section=`. `useSearchParams` follows `history.pushState`, so switching stays on `/ship` and reads nothing again:
 * the page already rendered every section, and this only shows one.
 */
const moveUrl = (href: string) => window.history.pushState(null, "", href);

export function ShipSections({ description, sections }: { description: string; sections: Record<ShipSection, React.ReactNode> }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const value = sectionOf(search.get("section") ?? undefined);
  return (
    <div className="flex max-w-4xl flex-col gap-7">
      <PageHeader
        title="Ship"
        description={description}
        view={<ButtonGroup label="Ship" items={SHIP_SECTIONS} value={value} onChange={(next) => moveUrl(hrefWithChanges(pathname, new URLSearchParams(search.toString()), { section: next === "releases" ? null : next }))} size="lg" />}
      />
      {SHIP_SECTIONS.map((section) => (
        <div key={section.value} hidden={section.value !== value} className="flex min-w-0 flex-col gap-5">
          {sections[section.value]}
        </div>
      ))}
    </div>
  );
}
