"use client";

import { useEffect } from "react";
import type { RoomRepository } from "../settings/repository-model";
import { shareRoomRepository } from "../settings/repository-read";

/** Hands Ship's server read of the room's repository to the browser's shared copy, so a review popover opened here reads none. */
export function ShareRepository({ workspace, repository }: { workspace: string; repository: RoomRepository }) {
  useEffect(() => shareRoomRepository(workspace, repository), [workspace, repository]);
  return null;
}
