import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { gatewayQuery, rateLimited, signInPath } from "./gateway/server";

export type Workroom = { id: string; name: string; owner: string; /** The owner's own name, from the gateway's rows (issue 784). Display only, and untrusted text. */ owner_name?: string; status: string; owner_org?: string | null; owner_left_at?: number | null; goal?: string | null; context?: string | null; brief_by?: string | null; brief_external?: boolean; require_person_review?: boolean; members?: unknown[]; /** Who left and why, sent only to those who manage access. Display only. */ removed?: unknown[]; /** Which organizations the room revoked and when (`{ org_id, revoked_at }`), sent only to those who manage access. Display only. */ org_revocations?: unknown[]; policy_version: number | null; /** The room's Planning switch: whether cycles are on. */ cycles_enabled?: boolean; /** The room's Decisions switch (issue 837): on unless its owner or an admin turned it off. */ decisions_enabled?: boolean; /** "Merge when approved" (2026-12-03): its owner's setting, or on for a working copy and off otherwise. */ merge_when_approved?: boolean; /** The room's Ship switch (issue 891): on unless its owner or an admin turned it off; off and locked in a room on an existing repository. */ ship_enabled?: boolean; ship_locked?: boolean; /** Who turned Ship off, named only to people in the room who aren't guests, and their own name from the gateway's rows: display only, untrusted text. */ ship_off_by?: string | null; ship_off_by_name?: string; /** The room's tags (issue 782), trimmed and lowercased, for those who read the brief. */ tags?: string[] };

const VALID_ID = /^[\w-]{1,128}$/;

/** The one read of a room per render, shared by everything that asks. */
const readWorkroom = cache((id: string) => gatewayQuery<Workroom>(`/api/v1/workspaces/${id}`));

/**
 * A room the viewer can't see and a room that doesn't exist must look the same, so anything short of success that names
 * this room becomes the one not-found page. Only an outage or the rate limit is different, and neither says anything about the room.
 */
export const loadWorkroom = cache(async (id: string): Promise<Workroom> => {
  if (!VALID_ID.test(id)) notFound();
  const result = await readWorkroom(id);
  if (result.ok) return result.data;
  if (result.status === 401) redirect(signInPath(`/w/${id}/overview`));
  // The rate limit says nothing about the room either, and has its own page with how long to wait.
  if (result.status === 429) return rateLimited(result.retryAfter);
  if (result.status >= 500) throw new Error("gateway_unavailable");
  notFound();
});

/**
 * The same read for the shell's Sidebar and breadcrumb, which only show the room's name. It never decides what the page
 * shows: anything but success is null, and the room's own layout still renders not-found, sign-in or the wait page.
 */
export async function peekWorkroom(id: string): Promise<Workroom | null> {
  if (!VALID_ID.test(id)) return null;
  try {
    const result = await readWorkroom(id);
    return result.ok ? result.data : null;
  } catch {
    return null;
  }
}

/** The API sends `policy_version` only to those who may manage access. This shows or hides a tab, and decides nothing. */
export const canManageWorkroom = (room: Pick<Workroom, "policy_version">) => room.policy_version !== null && room.policy_version !== undefined;

/** Display only. In an archived room Rust refuses every new command with `workspace_archived`. */
export const isArchived = (room: Pick<Workroom, "status">) => room.status === "archived";
