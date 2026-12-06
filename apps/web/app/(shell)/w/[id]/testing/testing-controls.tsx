"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ShowFilter } from "@/components/design-system/controls";
import { seedTestingNav } from "@/components/shell/testing-nav";
import { testingHref, TESTING_SHOWS, type TestingShow } from "./page-model";

/** The Testing page's Show filter (the demo's Everything, Failing, Not tested on the current build). */
export function TestingShowPicker({ roomId, value }: { roomId: string; value: TestingShow }) {
  const router = useRouter();
  return <ShowFilter items={TESTING_SHOWS} value={value} onChange={(show) => router.push(testingHref(roomId, show), { scroll: false })} />;
}

/** What the Testing page read of the switch, so the Sidebar doesn't ask again. */
export function SeedTestingNav({ roomId, on }: { roomId: string; on: boolean }) {
  useEffect(() => seedTestingNav(roomId, on), [roomId, on]);
  return null;
}
