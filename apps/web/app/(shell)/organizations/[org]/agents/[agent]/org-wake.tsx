"use client";

import { useRef, useState } from "react";
import { Notice } from "@/components/design-system/layout";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { clientQuery } from "@/lib/gateway/client";
import { AgentWakeSection } from "../../../../agents/agent-wake";
import type { AgentConnection, Wake } from "../../../../agents/model";

/**
 * Organization › an agent's wake address, for its organization's admins (apps/demo's `wakeOrgSection`; the architect's ruling of
 * 2026-12-29). After each set or clear this reads the agent again from the browser and shows that answer, never a guess. It
 * doesn't refresh the page, which would drop a signing secret shown once before the admin had copied it. A failed read keeps
 * the last wake it had, and says so.
 */
export function OrgWake({ agent, name, organization, wake, active, paired }: { agent: string; name: string; organization: string; wake: Wake; active: boolean; paired: boolean }) {
  const [current, setCurrent] = useState({ wake, active });
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const busy = useRef(false);
  const run: SheetApi<unknown>["run"] = async (command) => {
    if (busy.current) return null;
    busy.current = true;
    setSaving(true);
    try {
      return await command({ target: agent, version: null });
    } finally {
      const read = await clientQuery<AgentConnection>(`/api/agents/${encodeURIComponent(agent)}`).catch(() => null);
      if (read?.ok) {
        setCurrent({ wake: read.data.wake ?? null, active: read.data.status === "active" });
        setStale(false);
      } else setStale(true);
      busy.current = false;
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-4">
      {stale ? (
        <Notice tone="warning" role="alert" className="text-sm">
          Couldn&apos;t refresh, so this may be out of date. Reload the page to read it again.
        </Notice>
      ) : null}
      <AgentWakeSection name={name} organization={organization} viewer="admin" wake={current.wake} active={current.active} paired={paired} saving={saving} run={run} heading="h2" />
    </div>
  );
}
