"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { ReadFailure } from "@/components/shell/read-failure";
import { Button } from "@/components/ui/button";
import { visibleText } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { ConfirmAction } from "../team/confirm-action";
import { MOBILE_TARGET } from "../team/field";
import { dayOf, explainReleaseRefusal, forwardConfig, newerConfig, releaseConfigOf, releaseConflict, releaseView, WHAT_AN_APP_IS, type Prerequisites, type ReleaseConfig, type ReleaseView } from "./release-model";
import { DeployGrants, type DeployGrantsProps } from "./deploy-grants";
import { StateBadge } from "./state-badge";

/** A day, and who, only where they can be named. */
const byWhom = (day: string, who: string | null) => (who ? `${day} by ${who}` : day);

const Row = ({ term, children, mono = false }: { term: string; children: React.ReactNode; mono?: boolean }) => (
  <>
    <dt className="text-muted-foreground">{term}</dt>
    <dd className={cn("min-w-0 break-all", mono && "font-mono")}>{children}</dd>
  </>
);

/**
 * Release in Workroom Settings (M6 step 10(a), ADR 0010). Its state is what the server's reads say, and its controls are a
 * hint for the owner and admins, as people: Rust decides every command again. Unavailable shows when the deployment answers
 * release's routes as routes that don't exist, and then nothing here offers anything. No address here is a link: whether a
 * release is served isn't in these reads, and a live link shows only where it is real.
 *
 * Every prop crosses from the server page to this client component, so each must be serializable: names arrive as
 * strings the server resolved ("you", a name, or null for nobody named), never as a function.
 */
export function ReleaseSection({ roomId, view: read, prerequisites, mayConfigure, archived, setByName: readSetBy = null, grants = null }: { roomId: string; view: ReleaseView; prerequisites: Prerequisites; mayConfigure: boolean; archived: boolean; setByName?: string | null; grants?: Omit<DeployGrantsProps, "roomId"> | null }) {
  const commands = useCommands(useRoomVersion(roomPath(roomId), null));
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  // Our own change answers the configuration as it left it. The page's read stays behind until its refresh lands, so the
  // section shows, and sends the version of, that answer until then; a second change isn't refused as stale (issue 1380).
  // A change by someone else still moves the server past what we hold, and is refused as a conflict.
  const [answered, setAnswered] = useState<ReleaseConfig | null>(null);
  const ours = read.state !== "failed" && read.state !== "unavailable" && answered !== null && newerConfig(read.config, answered) === answered;
  const view = ours && answered ? releaseView({ kind: "on", data: answered }, prerequisites) : read;
  // Our own change set it, so it's ours to name.
  const setByName = ours ? "you" : readSetBy;
  if (view.state === "failed") return <ReadFailure />;
  if (view.state === "unavailable")
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StateBadge label={view.label} meaning={view.meaning} />
        <span className="text-sm text-muted-foreground">{view.text}</span>
      </div>
    );

  const { config } = view;
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/release-config`;
  const setEnabled = (enabled: boolean) =>
    send(base, { enabled, expected_version: config.version }, enabled ? "Release is on. Nothing is published until a release is asked for and approved." : "Release is off. This workroom's app is being unpublished.", {
      // A no-op today: this command sends no policy version. Kept so it can't take an unchecked one if it ever gains one.
      authority: true,
      method: "PUT",
      explain: explainReleaseRefusal,
      conflict: releaseConflict,
      onOk: (data: unknown) => setAnswered((shown) => forwardConfig(shown, releaseConfigOf(data))),
    });
  const controls = mayConfigure && !archived;

  return (
    <div className="space-y-3">
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <StateBadge label={view.label} meaning={view.meaning} />
        <span className="text-sm">{view.text}</span>
      </div>
      {view.missing.length > 0 ? (
        <ul id={reasonId} className="list-disc space-y-1 pl-5 text-sm">
          {view.missing.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <Row term="Approval">The owner or an admin approves each release, as a person. An agent never does.</Row>
        <Row term="Environment">Production, from merged and reviewed code. A preview, where this deployment has them, is on Ship.</Row>
        <Row term="App address" mono={config.default_host !== null}>
          {config.default_host ? visibleText(config.default_host) : <span className="font-sans text-muted-foreground">None yet. Podster gives the app its address.</span>}
        </Row>
        {config.default_host ? <Row term="Live">Not shown here. An address is live only once a release is served there.</Row> : null}
        <Row term="Last changed">{config.updated_at === null ? "Never" : byWhom(dayOf(config.updated_at), setByName)}</Row>
      </dl>

      {controls && view.state === "not-configured" ? (
        <ConfirmAction
          label="Switch release on"
          disabled={retrying}
          title="Switch release on for this workroom?"
          description={
            <span className="block space-y-2">
              <span className="block">This publishes nothing by itself. A release is made only from code Podster merged, when someone with a deployment grant asks for one, and the owner or an admin approves each one.</span>
              <span className="block">A released app is public, at an address Podster gives it, under Podster&apos;s name. Anyone can open it.</span>
              <span className="block">{WHAT_AN_APP_IS}</span>
            </span>
          }
          confirm="Switch release on"
          action={() => setEnabled(true)}
          focusAfter={after}
        />
      ) : null}
      {controls && view.state === "needs-approval" ? (
        // Marked, not really disabled, so it can take focus and its reasons are read with it. Clicking does nothing.
        <Button type="button" size="sm" variant="outline" aria-disabled aria-describedby={reasonId} className={`${MOBILE_TARGET} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`} onClick={(event) => event.preventDefault()}>
          Switch release on
        </Button>
      ) : null}
      {controls && view.state === "ready" ? (
        <ConfirmAction
          label="Switch release off"
          variant="destructive"
          destructive
          disabled={retrying}
          title="Switch release off for this workroom?"
          description="The app stops being served now, on every address, and anything waiting for approval or uploading ends. Every release's record is kept. Switching it on again publishes nothing until a new release is approved."
          confirm="Switch release off"
          action={() => setEnabled(false)}
          focusAfter={after}
        />
      ) : null}
      {mayConfigure && archived ? <p className="text-sm text-muted-foreground">This workroom is archived, so release can&apos;t be changed.</p> : null}
      {!mayConfigure ? <p className="text-sm text-muted-foreground">Only this workroom&apos;s owner and admins can change release.</p> : null}

      {grants ? <DeployGrants roomId={roomId} {...grants} /> : null}

      <p className="text-sm text-muted-foreground">
        The app&apos;s custom domain, and the preview&apos;s, are on{" "}
        <Link href={`/w/${encodeURIComponent(roomId)}/ship?section=settings`} prefetch={false} className="text-primary underline">
          Ship, under Settings
        </Link>
        .
      </p>
      <p className="text-sm text-muted-foreground">Switching release on grants nobody a deployment, and an agent never approves a release. Release doesn&apos;t serve a private workroom&apos;s app.</p>
    </div>
  );
}
