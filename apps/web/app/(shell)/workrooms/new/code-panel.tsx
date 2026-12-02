"use client";

import { useId, useState } from "react";
import { cn } from "cn";
import { Notice } from "@/components/design-system/layout";
import { FIELD } from "../../w/[id]/team/field";
import { nameProblem, publicWarning } from "../../w/[id]/settings/repository-model";
import type { RepoOffer } from "./create-model";
import { UpstreamPicker } from "./upstream-picker";
import type { CallbackOutcome, UpstreamOffer, UpstreamPick } from "./upstream-model";

export type CodeSource = "new" | "existing" | "none";

const OPTION = "flex w-full cursor-pointer items-start gap-2.5 rounded-[10px] border border-border px-3 py-2.5 text-left text-[13.5px] hover:border-muted-foreground has-[:checked]:border-foreground has-[:disabled]:cursor-default has-[:disabled]:opacity-60 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50";

type Props = {
  offer: RepoOffer;
  source: CodeSource;
  onSource: (source: CodeSource) => void;
  repoName: string;
  onRepoName: (name: string) => void;
  understood: boolean;
  onUnderstood: (understood: boolean) => void;
  locked: boolean;
  /** "Use my GitHub repository" (issue 741): shown only while the gateway's installations read answers. */
  upstream?: UpstreamOffer;
  outcome?: CallbackOutcome | null;
  pick?: UpstreamPick | null;
  onPick?: (pick: UpstreamPick | null) => void;
  beforeLeave?: () => void;
};

/**
 * "Code": where the room's code lives, as the demo's two stacked options. A new repository is the M5 managed repository,
 * asked for with `requestRepository` once the room exists, under the same rules as Code and releases. It's public on
 * GitHub, in Podster's organization, so the confirmation the security review asked for (F11) comes before anything is
 * created. "Use my GitHub repository" (issue 741, EXISTING-REPO.md section 3) is offered only while the gateway answers its
 * installations read, which it does only with `EXISTING_REPOSITORIES` on; it asks the same delegation as a new repository,
 * so it's unavailable for the same reason. Its link is asked for once the room exists, and the room decides.
 */
export function CodePanel({ offer, source, onSource, repoName, onRepoName, understood, onUnderstood, locked, upstream = { kind: "hidden" }, outcome = null, pick = null, onPick = () => undefined, beforeLeave }: Props) {
  const ids = { name: useId(), problem: useId(), warning: useId() };
  const [touched, setTouched] = useState(false);
  const problem = nameProblem(repoName);
  const canAsk = offer === "available" || offer === "unknown";
  const why = offer === "off" ? "Not available on this Podster deployment." : offer === "taken-back" ? "A Podster operator has taken managed repositories away from this organization." : "Podster sets one up for this workroom, public on GitHub.";
  return (
    <section aria-labelledby="create-code" className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-[22px] py-5">
      <h2 id="create-code" className="text-xs font-semibold tracking-[0.05em] text-faint uppercase">
        Code
      </h2>
      <div role="radiogroup" aria-labelledby="create-code" className="flex flex-col gap-2">
        <label className={OPTION}>
          <input type="radio" name="code-source" value="new" className="mt-0.5 size-4 accent-foreground" checked={source === "new"} disabled={!canAsk} onChange={() => !locked && onSource("new")} />
          <span>
            <b className="font-semibold">New repository</b>
            <span className="block text-[12.5px] text-faint">{why}</span>
          </span>
        </label>
        {upstream.kind !== "hidden" ? (
          <label className={OPTION}>
            <input type="radio" name="code-source" value="existing" className="mt-0.5 size-4 accent-foreground" checked={source === "existing"} disabled={!canAsk} onChange={() => !locked && onSource("existing")} />
            <span>
              <b className="font-semibold">Use my GitHub repository</b>
              <span className="block text-[12.5px] text-faint">{canAsk ? "Agents work in a copy. You get pull requests." : why}</span>
            </span>
          </label>
        ) : null}
        <label className={OPTION}>
          <input type="radio" name="code-source" value="none" className="mt-0.5 size-4 accent-foreground" checked={source === "none"} onChange={() => !locked && onSource("none")} />
          <span>
            <b className="font-semibold">No repository for now</b>
            <span className="block text-[12.5px] text-faint">The owner or an admin can create one later in Code and releases.</span>
          </span>
        </label>
      </div>
      {source === "existing" && upstream.kind !== "hidden" ? (
        <>
          {offer === "unknown" ? <p className="text-sm text-muted-foreground">We couldn&apos;t check whether repositories are available to this organization. Linking may be refused, and the workroom is still created.</p> : null}
          <UpstreamPicker offer={upstream} outcome={outcome} pick={pick} onPick={onPick} locked={locked} beforeLeave={beforeLeave} />
        </>
      ) : null}
      {source === "new" ? (
        <div className="flex flex-col gap-2.5">
          {offer === "unknown" ? <p className="text-sm text-muted-foreground">We couldn&apos;t check whether managed repositories are available to this organization. Asking may be refused, and the workroom is still created.</p> : null}
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.name} className="text-[13px] font-semibold">
              Repository name
            </label>
            <input
              id={ids.name}
              className={`${FIELD} font-mono`}
              value={repoName}
              maxLength={80}
              autoComplete="off"
              spellCheck={false}
              readOnly={locked}
              aria-invalid={touched && problem !== null}
              aria-describedby={ids.problem}
              onChange={(event) => onRepoName(event.target.value)}
              onBlur={() => setTouched(true)}
            />
            <p id={ids.problem} aria-live="polite" className={cn("text-[13px]", touched && problem ? "text-foreground" : "text-faint")}>
              {touched && problem ? problem : "Lower-case letters, digits and hyphens, at most 64 characters. Some names are reserved."}
            </p>
          </div>
          <p className="text-[13px] text-muted-foreground">Repository visibility: public. Private repositories aren&apos;t available yet. It&apos;s separate from who can see the workroom.</p>
          <Notice as="div" tone="warning" id={ids.warning} className="space-y-1.5 text-[13px]">
            {publicWarning(null).map((line) => (
              <p key={line}>{line}</p>
            ))}
            <p>Creating a repository grants nobody access to it. The owner and admins grant push or merge in the workroom&apos;s Settings → Code and releases.</p>
          </Notice>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4" checked={understood} aria-describedby={ids.warning} aria-disabled={locked || undefined} onChange={(event) => !locked && onUnderstood(event.target.checked)} />
            <span>Create it public on GitHub, as described above</span>
          </label>
        </div>
      ) : null}
    </section>
  );
}
