"use client";

import { useRef } from "react";
import { visibleText } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../team/commands";
import { ConfirmAction } from "../team/confirm-action";
import { CommitRef } from "./preview-section";
import { explainPromotionRefusal, promotionReason, type PromotionView } from "./promotion-model";
import { shortCommit } from "./preview-model";

const Mono = ({ children }: { children: string }) => <span className="font-mono">{visibleText(children)}</span>;

/**
 * Ship · Preview · Promote (issue 835, slice R5), as the demo's promotion block under the preview lays it out: with a
 * separate Release branch, the owner and human admins promote the Preview branch's head into it, as people, and once it is
 * promoted it says so: the new build the promotion made is the release candidate, which step 3 previews and releases. Shown
 * only to whoever read the release
 * configuration, the owner and admins as people, since it names both branches. `controls` is false in an archived room or
 * where the page can't offer the action. Rust decides every promotion and preview again.
 *
 * - `preview` and `release`: the two branches' names, from the configuration.
 * - `previewing`: the commit the room's preview shows now, if any, so the block can say it's an older build or the candidate.
 */
export function PromotionSection({ roomId, view, preview, release, previewing, repository, controls }: { roomId: string; view: PromotionView; preview: string; release: string; previewing: string | null; repository: string | null; controls: boolean }) {
  const commands = useCommands(null);
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const ws = encodeURIComponent(roomId);
  const isCandidate = view.kind === "promoted" && previewing === view.sha;
  const heading =
    previewing && !isCandidate ? (
      <>
        Preview of <Mono>{preview}</Mono> at <CommitRef sha={previewing} repository={repository} />. To release this, promote it to <Mono>{release}</Mono> first.
      </>
    ) : (
      <>
        Customers get only what&apos;s on <Mono>{release}</Mono>.
      </>
    );

  const promote = (from: string) =>
    send(`/api/v1/workspaces/${ws}/release-promotions`, { expected_sha: from }, `Promoting ${preview} at ${shortCommit(from)} to ${release}. Nothing goes live now.`, { explain: explainPromotionRefusal });

  let body: React.ReactNode;
  if (view.kind === "running") {
    body = (
      <p className="text-sm text-muted-foreground">
        Promoting <Mono>{preview}</Mono> at <CommitRef sha={view.from} repository={repository} /> to <Mono>{release}</Mono>… Podster&apos;s merge App is merging its pull request.
      </p>
    );
  } else if (view.kind === "unknown") {
    body = (
      <p className="text-sm text-foreground">
        Podster couldn&apos;t tell whether GitHub merged the promotion of <CommitRef sha={view.from} repository={repository} />, so it recorded nothing. Releases still come from what <Mono>{release}</Mono> had before. Podster&apos;s operators may need to look.
      </p>
    );
  } else if (view.kind === "promoted") {
    body = (
      <p className="text-sm text-muted-foreground">
        Promoted. <Mono>{release}</Mono> is at <CommitRef sha={view.sha} repository={repository} />, the release candidate below.
      </p>
    );
  } else if (view.kind === "promote") {
    body = (
      <>
        {view.failed !== null ? <p className="text-sm text-foreground">The last promotion didn&apos;t go through. {promotionReason(view.failed)} Nothing was published.</p> : null}
        <p className="text-sm text-muted-foreground">
          The owner and human admins promote <Mono>{preview}</Mono> to <Mono>{release}</Mono>, as people. A promotion publishes nothing.
        </p>
        {controls ? (
          <div>
            <ConfirmAction
              label={`Promote to ${release}`}
              disabled={retrying}
              title={
                <>
                  Promote <Mono>{preview}</Mono> at {shortCommit(view.from)} to <Mono>{release}</Mono>?
                </>
              }
              description={`Podster's merge App merges it through a pull request. That makes a new build on ${release}, which needs its own approval before customers get it. Nothing goes live now.${previewing && previewing !== view.from && !isCandidate ? " The preview shows an older build." : ""}`}
              confirm="Promote"
              action={() => promote(view.from)}
              focusAfter={after}
            />
          </div>
        ) : null}
      </>
    );
  } else {
    body = (
      <p className="text-sm text-muted-foreground">
        Nothing new on <Mono>{preview}</Mono> to promote. Agents&apos; approved work merges there first.
      </p>
    );
  }

  return (
    <section aria-label="Promote" className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3">
      <b className="text-sm font-semibold">{heading}</b>
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      {body}
    </section>
  );
}
