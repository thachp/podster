"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Notice } from "@/components/design-system/layout";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { A2aEndpointSection } from "../../../../agents/a2a-endpoint";
import type { A2aEndpoint } from "../../../../agents/model";

/**
 * Organization › an agent's A2A endpoint, for its organization's admins (apps/demo's `a2aOrgSection`, rulings 122 and 124):
 * the same section as on Your agents. The page shows it only when the agent read carried an endpoint, and that read answers
 * only the organization's admins. Each change reads the page again, so what shows is the server's answer, never a guess.
 */
export function OrgA2aEndpoint({ agent, name, endpoint, active }: { agent: string; name: string; endpoint: NonNullable<A2aEndpoint>; active: boolean }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const run: SheetApi<unknown>["run"] = async (command) => {
    setSaving(true);
    setUnconfirmed(false);
    try {
      return await command({ target: agent, version: null });
    } finally {
      setSaving(false);
      router.refresh();
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-4">
      {unconfirmed ? (
        <Notice tone="warning" role="alert" className="text-sm">
          We couldn&apos;t confirm that, so it may or may not have gone through. This shows the latest we could read.
        </Notice>
      ) : null}
      <A2aEndpointSection name={name} endpoint={endpoint} active={active} saving={saving} run={run} onUnconfirmed={() => setUnconfirmed(true)} />
    </div>
  );
}
