"use client";

import { useState } from "react";
import { Notice } from "@/components/design-system/layout";
import { Button } from "@/components/ui/button";
import { useSwitchOrg } from "@/components/shell/switch-org";
import { MOBILE_TARGET } from "../w/[id]/team/field";

/**
 * A link named another of the person's organizations. The page shows only the one they're working in (issue 740), so this
 * says which that is and offers to switch, as Working in does. The names come from the person's own `/api/orgs` read, already
 * plain text.
 */
export function SwitchToAsked({ asked, current }: { asked: { id: string; name: string }; current: string }) {
  const switchTo = useSwitchOrg();
  const [switching, setSwitching] = useState(false);
  return (
    <Notice as="div" tone="info" className="flex flex-wrap items-center gap-3">
      <span className="min-w-0 flex-1">
        You&apos;re working in {current}. Switch to {asked.name} to see its people and settings.
      </span>
      <Button
        type="button"
        size="sm"
        className={MOBILE_TARGET}
        disabled={switching}
        onClick={() => {
          setSwitching(true);
          switchTo(asked.id, "/organization");
        }}
      >
        Switch to {asked.name}
      </Button>
    </Notice>
  );
}
