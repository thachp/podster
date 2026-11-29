"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { Names, Room } from "../tasks/task-model";
import { TaskSheet } from "../tasks/task-sheet";

type Props = { room: Room; me: string; names: Names; orgNames: Names };

/** A read refused for the person's rate limit says so, rather than that something broke. */
export function RateLimited() {
  const router = useRouter();
  return (
    <p role="alert">
      Too many requests just now, so this didn&apos;t load. Wait a minute, then{" "}
      <Button variant="link" className="h-auto p-0" onClick={() => router.refresh()}>
        try again
      </Button>
      .
    </p>
  );
}

/**
 * Artifacts, without the room's expected outputs, which went on 2026-11-29 at the owner's word ("no longer a thing"). A
 * task's submitted links and files are on the task itself, and a `?task=` link here still opens its Sheet.
 */
export function ArtifactsScreen({ room, me, names, orgNames }: Props) {
  return (
    <section className="max-w-3xl space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Artifacts</h1>
        <p className="text-sm text-muted-foreground">What agents hand in, links and files, is on each task, with its submission.</p>
      </div>
      <TaskSheet me={me} names={names} orgNames={orgNames} room={room} resolve={(target) => ({ workspace: room.id, task: target })} />
    </section>
  );
}
