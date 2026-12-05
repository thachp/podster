"use client";

import { useRef } from "react";
import { Button } from "@/components/design-system/button";
import { visibleText } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../team/commands";
import { explainPublishRefusal, shortCommit } from "./preview-model";
import { explainRollbackRefusal } from "./ship-model";
import { ShipConfirm } from "./ship-confirm";
import { historyTime, liveHeading, releaseInSentence, type ReleaseNow } from "./release-history";

/**
 * The banner at the top of Releases (the demo's `.live` panel, gap item 4a): what customers have now, by the server's own
 * `served`, its host where a read names one, Open live site only to an https address a read gave, and "Something wrong? Go
 * back…" on the newest release that was live and has been replaced or taken off. Go back keeps History's gate (`mayGoBack`:
 * the viewer's own live deployment grant, where release controls show at all), is a new release that needs approval like any
 * other, and the dialog says so first. Rust decides it again.
 */
export function LiveBanner({ roomId, now, mayGoBack }: { roomId: string; now: ReleaseNow; mayGoBack: boolean }) {
  const commands = useCommands(null);
  const { send, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const { live, goBackTo: target } = now;
  if (!live) return null;
  const heading = liveHeading(live);
  // When it went live, as the demo's "since Tuesday" says it; a release live again after a go-back is its own release.
  const since = live.release.servedAt;
  const detail = [
    live.host ? visibleText(live.host) : null,
    live.againOf ? `put back as ${releaseInSentence(live.release)}` : null,
    since !== null ? `since ${historyTime(since)}` : null,
  ].filter(Boolean);
  const commit = target ? shortCommit(target.commitSha) : "";
  return (
    <section aria-labelledby="ship-live" data-slot="panel" className="flex flex-col rounded-[14px] border border-border bg-surface px-[22px] py-5">
      <div className="flex flex-wrap items-center gap-x-[18px] gap-y-3">
        <span aria-hidden className="inline-block size-2.5 flex-none rounded-full bg-done motion-safe:animate-pulse" />
        <div className="min-w-[200px] flex-1">
          <h2 id="ship-live" className="text-[15px] font-semibold">
            {heading}
          </h2>
          {detail.length > 0 ? <p className="text-sm break-words text-faint">{detail.join(" · ")}</p> : null}
        </div>
        {live.link ? (
          <Button asChild kind="plain">
            <a href={live.link} target="_blank" rel="noopener noreferrer">
              Open live site
            </a>
          </Button>
        ) : null}
        {mayGoBack && target ? (
          <ShipConfirm
            kind="ghost"
            label="Something wrong? Go back…"
            disabled={retrying}
            title={`Go back to ${releaseInSentence(target)}?`}
            description={
              <>
                <p>
                  This asks for a new release of commit <code className="font-mono">{commit}</code>, which customers had before. It needs approval by the owner or an admin, as any release does, and nothing changes for customers until then.
                </p>
                <p>What {releaseInSentence(live.release)} added stays in your code. It&apos;s only taken off the live site, and you can release it again through a preview.</p>
              </>
            }
            confirm="Ask to go back"
            action={() =>
              send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/releases/${encodeURIComponent(target.id)}/rollback`, {}, `Asked. Going back to commit ${commit} waits for the owner or an admin to approve it.`, {
                explain: (code, status) => explainRollbackRefusal(code, explainPublishRefusal, status),
              })
            }
            focusAfter={after}
          />
        ) : null}
      </div>
      <div ref={after} tabIndex={-1} className="outline-none [&>div:not(:empty)]:mt-3">
        <CommandNotice commands={commands} />
      </div>
    </section>
  );
}
