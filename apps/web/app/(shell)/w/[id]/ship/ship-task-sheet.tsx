"use client";

import { TaskSheet } from "../tasks/task-sheet";
import { parseCrossRoomTarget } from "../tasks/task-model";
import type { Names } from "../tasks/task-model";

/**
 * The Task Sheet that Ship's approval cards open (their Open task). It's a client component of its own because `resolve`
 * is a function, and a server component can't hand a function to a client component: Ship's server render threw doing
 * that whenever a release waited for approval (staging, 2026-11-30). Everything passed in here is plain data.
 */
export function ShipTaskSheet({ me, names, orgNames }: { me: string; names: Names; orgNames: Names }) {
  return <TaskSheet me={me} names={names} orgNames={orgNames} resolve={parseCrossRoomTarget} />;
}
