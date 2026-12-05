"use client";

import { useEffect, useState } from "react";
import { readRoomRepository } from "../settings/repository-read";

/**
 * Whether the room's repository is linked and ready, as its read says: only then may a task be marked no code (2026-12-03), or switched
 * to it (issue 974).
 * Display only, from the read shared for a minute with the rest of the room's screens; the server decides again on create.
 */
export function useLinkedRepository(workspace: string) {
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readRoomRepository(workspace, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setLinked(result.ok && result.data?.repository?.status === "ready");
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [workspace]);
  return linked;
}
