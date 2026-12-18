"use client";

import { useState } from "react";
import { Notice } from "@/components/design-system/layout";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { clientQuery } from "@/lib/gateway/client";
import { A2aEndpointSection } from "../../../../agents/a2a-endpoint";
import type { A2aEndpoint, AgentConnection } from "../../../../agents/model";

/**
 * Organization › an agent's A2A endpoint, for its organization's admins (apps/demo's `a2aOrgSection`, rulings 122 and 124):
 * the same section as on Your agents. The page shows it only when the agent read carried an endpoint, and that read answers
 * only the organization's admins. After each change this reads the agent again from the browser and shows that answer, never
 * a guess. It doesn't refresh the page: a page read that failed would unmount the section and drop a secret shown once
 * before the admin had copied it. A failed read keeps the last endpoint it had, and says so.
 */
export function OrgA2aEndpoint({ agent, name, endpoint, active }: { agent: string; name: string; endpoint: NonNullable<A2aEndpoint>; active: boolean }) {
  const [current, setCurrent] = useState<{ endpoint: A2aEndpoint; active: boolean }>({ endpoint, active });
  const [saving, setSaving] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [stale, setStale] = useState(false);
  const run: SheetApi<unknown>["run"] = async (command) => {
    setSaving(true);
    setUnconfirmed(false);
    try {
      return await command({ target: agent, version: null });
    } finally {
      const read = await clientQuery<AgentConnection>(`/api/agents/${encodeURIComponent(agent)}`).catch(() => null);
      if (read?.ok) {
        setCurrent({ endpoint: read.data.a2a_endpoint ?? null, active: read.data.status === "active" });
        setStale(false);
      } else {
        setStale(true);
      }
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-4">
      {unconfirmed ? (
        <Notice tone="warning" role="alert" className="text-sm">
          We couldn&apos;t confirm that, so it may or may not have gone through. This shows the latest we could read.
        </Notice>
      ) : null}
      {stale ? (
        <Notice tone="warning" role="alert" className="text-sm">
          Couldn&apos;t refresh, so this may be out of date. Reload the page to read it again.
        </Notice>
      ) : null}
      <A2aEndpointSection name={name} endpoint={current.endpoint} active={current.active} saving={saving} run={run} onUnconfirmed={() => setUnconfirmed(true)} />
    </div>
  );
}
