"use client";

import { useId, useRef, useState } from "react";
import { SettingsList, SettingsRow } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { Button } from "@/components/ui/button";
import { visibleText } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../team/commands";
import { ConfirmAction, ConfirmDialog } from "../team/confirm-action";
import { FIELD, MOBILE_TARGET } from "../team/field";
import { forwardConfig, releaseConfigOf, type ReleaseConfig } from "../settings/release-model";
import { branchesConflict, branchesOf, branchNameProblem, explainBranchRefusal, setupReason, stateChip, type Branches } from "./branches-model";

const Mono = ({ children }: { children: string }) => <span className="font-mono">{visibleText(children)}</span>;

/**
 * Ship · Settings · Branches (issue 835, slice R4), as the demo's `branchSection` lays it out: the Preview branch, read
 * only, and the Release branch, with its setup's state. The owner and admins, as people, are the only ones the
 * configuration read answers, so only they reach this; `controls` is false in an archived room. Rust decides each change
 * again, and refuses a name GitHub already has, and any change while a setup runs.
 */
export function BranchesSection({ roomId, branches: read, controls }: { roomId: string; branches: Branches; controls: boolean }) {
  const commands = useCommands(null);
  // Each change answers the configuration as it left it. Ship's refresh renders the whole page again and the read stays
  // behind until it lands, so the section shows, and sends the version of, that answer until then: a second change isn't
  // refused as stale (issue 1380). Someone else's change still moves the server past it and is refused as a conflict.
  const [answered, setAnswered] = useState<ReleaseConfig | null>(null);
  const fromAnswer = answered !== null && answered.version > read.version ? branchesOf(answered) : null;
  const branches = fromAnswer ?? read;
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState(false);
  const [draft, setDraft] = useState("release");
  const [touched, setTouched] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const ids = { name: useId(), help: useId() };
  const { preview, release, state, reason, releasingFrom } = branches;
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/release-config`;
  const setBranch = (name: string | null, success: string) =>
    send(base, { enabled: true, expected_version: branches.version, release_branch: name }, success, {
      method: "PUT",
      explain: (code, status) => explainBranchRefusal(code, status, name),
      conflict: branchesConflict,
      onOk: (data: unknown) => setAnswered((shown) => forwardConfig(shown, releaseConfigOf(data))),
      onDone: (outcome) => {
        if (outcome.kind === "ok") setForm(false);
      },
    });
  const trimmed = draft.trim();
  const problem = branchNameProblem(trimmed, preview);
  const chip = stateChip(state);

  const releaseLine = !release ? (
    <>
      Same as the preview branch, <Mono>{preview}</Mono>. A release is of its newest build.
    </>
  ) : state === "ready" ? (
    <>
      <Mono>{release}</Mono> · Only Podster&apos;s promotions write this branch. Each promotion makes a new build, which needs its own approval.
    </>
  ) : state === "setting_up" ? (
    <>
      <Mono>{release}</Mono> · Podster is creating it from the newest reviewed build on <Mono>{preview}</Mono> and protecting it. Until it&apos;s ready, releases still come from <Mono>{releasingFrom}</Mono>.
    </>
  ) : (
    <>
      <Mono>{release}</Mono> · {setupReason(reason)} Releases still come from <Mono>{releasingFrom}</Mono>.
    </>
  );

  return (
    <section aria-label="Branches" data-slot="panel" className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-5 py-4">
      <h2 className="text-sm font-semibold">Branches</h2>
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      <SettingsList>
        <SettingsRow
          label="Preview branch"
          description={
            <>
              <Mono>{preview}</Mono> · The repository&apos;s default branch. Task pull requests merge here, and previews are made from it. It can&apos;t be changed yet.
            </>
          }
        >
          <Status meaning="done">Ready</Status>
        </SettingsRow>
        <SettingsRow label="Release branch" description={releaseLine}>
          {release ? <Status meaning={chip.meaning}>{chip.label}</Status> : <span className="text-sm text-muted-foreground">Same branch</span>}
        </SettingsRow>
      </SettingsList>

      {controls && !release && !form ? (
        <div>
          <Button type="button" size="sm" variant="outline" className={MOBILE_TARGET} onClick={() => setForm(true)}>
            Use a separate release branch…
          </Button>
        </div>
      ) : null}

      {controls && form ? (
        // early-input: not needed, the form renders only after a click opens it.
        <form
          aria-label="Release branch name"
          className="flex flex-col gap-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!problem) setAsking(trimmed);
          }}
        >
          <div className="space-y-1">
            <label htmlFor={ids.name} className="text-sm font-medium">
              Release branch name
            </label>
            <input
              id={ids.name}
              className={`${FIELD} max-w-sm font-mono`}
              value={draft}
              placeholder="release"
              autoComplete="off"
              spellCheck={false}
              maxLength={100}
              disabled={retrying}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={touched && problem !== ""}
              aria-describedby={ids.help}
            />
          </div>
          <p id={ids.help} className={touched && problem ? "text-[13px] text-foreground" : "text-[13px] text-muted-foreground"}>
            {touched && problem ? problem : "Pick a name that doesn't exist yet. Podster creates the branch from a reviewed build."}
          </p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" className={MOBILE_TARGET} disabled={retrying}>
              Continue
            </Button>
            <Button type="button" size="sm" variant="ghost" className={MOBILE_TARGET} onClick={() => setForm(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={
          <>
            Release from <Mono>{asking ?? ""}</Mono>?
          </>
        }
        description={
          <>
            Podster creates <Mono>{asking ?? ""}</Mono> from the newest reviewed build on <Mono>{preview}</Mono> and protects it, so agents can&apos;t push to it. After that, work reaches it only when you or a human admin promote <Mono>{preview}</Mono>. Releases waiting for approval end and have to be asked again. What&apos;s live stays live.
          </>
        }
        confirm={`Set up ${asking ?? ""}`}
        action={async () => {
          const name = asking;
          await setBranch(name, `Setting up ${name}. Releases come from ${releasingFrom} until it's ready.`);
          setAsking(null);
        }}
        focusAfter={after}
      />

      {controls && release && state !== "setting_up" ? (
        <div className="flex flex-wrap gap-2">
          {state === "failed" ? (
            <ConfirmAction
              label="Try again"
              disabled={retrying}
              title={
                <>
                  Set up <Mono>{release}</Mono> again?
                </>
              }
              description="Podster tries the setup again from where it stopped. Releases waiting for approval end and have to be asked again. What's live stays live."
              confirm="Try again"
              action={() => setBranch(release, `Setting up ${release} again.`)}
              focusAfter={after}
            />
          ) : null}
          <ConfirmAction
            label={`Release from ${preview} again…`}
            variant="ghost"
            disabled={retrying}
            title={
              <>
                Release from <Mono>{preview}</Mono> again?
              </>
            }
            description={
              <>
                <Mono>{release}</Mono> stays on GitHub, still protected, and Podster stops releasing from it. Releases waiting for approval end and have to be asked again. What&apos;s live stays live.
              </>
            }
            confirm={`Release from ${preview}`}
            action={() => setBranch(null, `Releases come from ${preview} again.`)}
            focusAfter={after}
          />
        </div>
      ) : null}

      <p className="text-[13px] text-muted-foreground">
        The owner and human admins can change these, as people. Agents never can, and branch names never appear in what Podster tells agents. Whatever you choose, a release is of the release branch&apos;s newest build: an older one is refused, and customers keep what they have.
      </p>
    </section>
  );
}
