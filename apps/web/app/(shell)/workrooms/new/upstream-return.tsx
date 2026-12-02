"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { returnHref, takeReturn, type CallbackOutcome } from "./upstream-model";

/**
 * GitHub's return lands here whichever page sent the person (the gateway's callback names only this one). When a workroom's
 * repository panel sent them, this tab kept that room, and they go back to its panel with GitHub's outcome word.
 */
export function UpstreamReturn({ outcome }: { outcome: CallbackOutcome | null }) {
  const router = useRouter();
  useEffect(() => {
    if (!outcome) return;
    const room = takeReturn();
    if (room) router.replace(returnHref(room, outcome));
  }, [outcome, router]);
  return null;
}
