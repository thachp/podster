import Link from "next/link";
import { Check } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/design-system/button";
import { failedStep, GO_BACK_STEPS, RELEASE_STEPS, releaseFailureWords, releaseInSentence, releaseLabel, stepAt, type ReleaseNow, type ReleaseRecord } from "./release-history";

/**
 * The panels the demo puts between the live banner and the steps (gap item 4b): a release on its way, the newest release
 * that didn't go live, and the release a go-back took off the live site. All from `releaseNow`, worked out from reads Ship
 * already makes, and none of it decides anything.
 *
 * Decision 266: while previews are on, the web releases only from a current preview, so "Try again" and "Release N again"
 * take the viewer to step 3, Release to customers, which offers what the current preview allows; neither releases directly.
 * There is no deploy-log read, and logs stay ID-only, so a failure says only its reason code, in plain words.
 */

type StepMark = "ok" | "run" | "failed" | "todo";

function Steps({ names, marks, label }: { names: readonly string[]; marks: StepMark[]; label: string }) {
  return (
    <ol aria-label={label} className="flex flex-wrap gap-1.5">
      {names.map((name, i) => {
        const mark = marks[i];
        return (
          <li key={name} className={cn("inline-flex h-7 items-center gap-[7px] rounded-full bg-sunk px-2.5 text-[12.5px]", mark === "ok" ? "text-done" : mark === "run" ? "text-build" : mark === "failed" ? "font-medium text-foreground" : "text-muted-foreground")}>
            {mark === "ok" ? <Check aria-hidden strokeWidth={3} className="size-3" /> : mark === "failed" ? <span aria-hidden>!</span> : <span aria-hidden className="inline-block size-1.5 rounded-full bg-current" />}
            {name}
            <span className="sr-only">{mark === "ok" ? ", done" : mark === "run" ? ", under way" : mark === "failed" ? ", stopped here" : ", not yet"}</span>
          </li>
        );
      })}
    </ol>
  );
}

const PANEL = "flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-5 py-[18px]";

/** "Releasing…" or "Going back to release 3…", with the step its state says it's at. */
export function ReleaseGoing({ going }: { going: NonNullable<ReleaseNow["going"]> }) {
  const { release, backTo } = going;
  const at = stepAt(release);
  const names = release.rollbackTo ? GO_BACK_STEPS : RELEASE_STEPS;
  const heading = release.rollbackTo ? `Going back to ${backTo ? releaseInSentence(backTo) : "an earlier release"}…` : "Releasing…";
  return (
    <section aria-labelledby="ship-going" data-slot="panel" className={PANEL}>
      <h2 id="ship-going" className="text-[15px] font-semibold">
        {heading}
      </h2>
      <Steps names={names} marks={names.map((_, i) => (i < at ? "ok" : i === at ? "run" : "todo"))} label={release.rollbackTo ? "Going back" : "Release steps"} />
      <p className="text-sm text-muted-foreground">It&apos;s live only once Podster has seen it served. Until then, customers keep what they have.</p>
    </section>
  );
}

/** Links styled as the demo's buttons. Each goes to a control elsewhere on the page or in the room, which decides again. */
function Actions({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap gap-2">{children}</div>;
}

const FixTask = ({ href, primary }: { href: string; primary: boolean }) => (
  <Button asChild kind={primary ? "ink" : "ghost"}>
    <Link href={href} prefetch={false}>
      Write a fix task
    </Link>
  </Button>
);

/**
 * "The release didn't go live": its reason in words and as its code, the step it stopped at only where the code says which,
 * and what customers kept. Try again goes to step 3 (decision 266), only for someone step 3 would offer a release to.
 */
export function ReleaseFailed({ release, live, mayRelease, fixTaskHref }: { release: ReleaseRecord; live: ReleaseRecord | null; mayRelease: boolean; fixTaskHref: string | null }) {
  const stopped = failedStep(release.failureCode);
  const kept = live ? `Customers were kept on ${releaseInSentence(live)}. Nothing changed for them.` : "Nothing changed for customers.";
  return (
    <section aria-labelledby="ship-failed" data-slot="panel" className={PANEL}>
      <h2 id="ship-failed" className="text-[15px] font-semibold">
        The release didn&apos;t go live
      </h2>
      {stopped !== null ? <Steps names={RELEASE_STEPS} marks={RELEASE_STEPS.map((_, i) => (i < stopped ? "ok" : i === stopped ? "failed" : "todo"))} label="Release steps" /> : null}
      <p className="text-sm text-muted-foreground">
        {releaseLabel(release)} stopped: {releaseFailureWords(release.failureCode)}. {kept}
        {release.failureCode ? (
          <>
            {" "}
            Reason code: <code className="font-mono">{release.failureCode}</code>.
          </>
        ) : null}
      </p>
      {mayRelease || fixTaskHref ? (
        <Actions>
          {mayRelease ? (
            <Button asChild kind="ink">
              <a href="#ship-release">Try again</a>
            </Button>
          ) : null}
          {fixTaskHref ? <FixTask href={fixTaskHref} primary={!mayRelease} /> : null}
        </Actions>
      ) : null}
      {mayRelease ? <p className="text-[13px] text-muted-foreground">Trying again releases from the current preview, in Release to customers below, so customers get what you tried.</p> : null}
    </section>
  );
}

/**
 * "Off the live site": the release a go-back replaced. Its changes are still in the code. Releasing it again goes through a
 * current preview, so the control goes to step 3 (decision 266), only for someone step 3 would offer a release to.
 */
export function TakenOff({ release, mayRelease, fixTaskHref }: { release: ReleaseRecord; mayRelease: boolean; fixTaskHref: string | null }) {
  return (
    <section aria-labelledby="ship-taken-off" data-slot="panel" className={cn(PANEL, "gap-2.5")}>
      <span className="text-xs font-semibold tracking-wide text-faint uppercase">Off the live site</span>
      <h2 id="ship-taken-off" className="text-[15px] font-semibold">
        {releaseLabel(release)}
      </h2>
      <p className="text-sm text-muted-foreground">Its changes are still in your code. Fix what was wrong first, or put it back as it was through a preview.</p>
      {mayRelease || fixTaskHref ? (
        <Actions>
          {fixTaskHref ? <FixTask href={fixTaskHref} primary /> : null}
          {mayRelease ? (
            <Button asChild kind="plain">
              <a href="#ship-release">{release.number !== null ? `Release ${release.number} again` : "Release it again"}</a>
            </Button>
          ) : null}
        </Actions>
      ) : null}
    </section>
  );
}
