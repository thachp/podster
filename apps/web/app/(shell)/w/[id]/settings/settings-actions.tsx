"use client";

import { useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { RepositoryGrantForm, type RepositoryGrantFormProps } from "../team/repository-grants";
import { TeamActions, type TeamAction } from "../team/team-actions";
import { DeployGrantForm, type DeployGrantFormProps } from "./deploy-grants";

export type SettingsActionsProps = {
  /** Offered only where `mayGrantRepository` says this viewer gives repository grants; null otherwise. */
  repository: (RepositoryGrantFormProps & { policyVersion: number }) | null;
  /** Offered only where the deploy grants read says this viewer may give one (`mayGive`); null otherwise. */
  deploy: (DeployGrantFormProps & { policyVersion: number }) | null;
};

/**
 * Settings' Actions menu (issue 789): Grant repository access and Grant deployment, each a focused dialog instead of a form
 * that's always open on the page. It's Team's menu and modal, so focus goes back to the menu's button and Escape closes it.
 * The server's page offers each item only where its reads say the viewer may use it, exactly where the inline form showed
 * before, and nothing is drawn without any. Opening a dialog sends nothing: only its submit does, and Rust decides each grant.
 *
 * Each dialog's commands live here, which stays mounted, so a lost answer's Try again survives closing the dialog, and what
 * the server answered, a refusal included, is said in the dialog in the words the form used.
 */
export function SettingsActions({ repository, deploy }: SettingsActionsProps) {
  // One version for both, shared with the rest of the room, so a grant just given doesn't make the next one stale.
  // With neither offered there's no room to read and nothing is sent; the path is never used then (a null version never reads).
  const roomId = repository?.roomId ?? deploy?.roomId ?? null;
  const readPath = roomId === null ? "" : roomPath(roomId);
  const repositoryCommands = useCommands(useRoomVersion(readPath, roomId === null ? null : (repository?.policyVersion ?? null)));
  const deployCommands = useCommands(useRoomVersion(readPath, roomId === null ? null : (deploy?.policyVersion ?? null)));
  const actions: TeamAction[] = [];
  if (repository)
    actions.push({
      id: "grant-repository",
      label: "Grant repository access",
      title: "Grant repository access",
      commands: repositoryCommands,
      form: ({ send }) => <RepositoryGrantForm {...repository} send={send} clear={repositoryCommands.clear} />,
    });
  if (deploy)
    actions.push({
      id: "grant-deployment",
      label: "Grant deployment",
      title: "Give a deployment grant",
      commands: deployCommands,
      form: ({ send }) => <DeployGrantForm {...deploy} send={send} clear={deployCommands.clear} />,
    });
  return <TeamActions actions={actions} />;
}
