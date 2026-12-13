import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { settingsHref } from "../settings/settings-model";

/** The heading the demo's Ship page keeps while Ship is off. */
export const SHIP_OFF_DESCRIPTION = "Approving puts work in your code. Releasing puts it in front of customers.";

const panel = "flex flex-col gap-2.5 rounded-[14px] border border-border bg-surface px-5 py-4";

/**
 * Ship in a room on an existing repository (issue 891; the demo's locked `shipOffPage()`): off and locked. Approved work goes
 * to the person's repository as a pull request, and nothing here turns Ship on.
 */
export function ShipLocked() {
  return (
    <section role="status" aria-label="Ship is off and locked" className={panel}>
      <span className="self-start text-[12.5px] text-faint">Off · locked</span>
      <b className="font-semibold">Ship is off in workrooms on your own repository</b>
      <p className="text-sm text-muted-foreground">
        Agents work in Podster&apos;s copy of your repository. When you approve their work, Podster opens a pull request on GitHub, and you merge and deploy it your own way. Podster doesn&apos;t make previews or releases here, and agents that ask are told Ship is off.
      </p>
      <p className="text-[13px] text-faint">Settings › General shows Ship as off. It can&apos;t be turned on in a workroom on your own repository.</p>
    </section>
  );
}

/**
 * Ship turned off (issue 891; the demo's `shipOffPage()`): what's refused, that nothing was taken down, who turned it off
 * (named only where the server named them: people who aren't guests, never to an agent), and the way back, which is the one
 * switch in Settings › General. Offered as a link to those the server lets change it; anyone else is told who can.
 */
export function ShipOffNotice({ roomId, offBy, offByName, me, manages, waiting }: { roomId: string; offBy: string | null; offByName: string | null; me: string | null; manages: boolean; waiting: number }) {
  const who = offBy !== null && offBy === me ? "You" : offByName ? plainName(offByName) : offBy ? "Someone" : null;
  return (
    <section role="status" aria-label="Ship is off" className={panel}>
      <span className="text-[12.5px] uppercase tracking-wide text-faint">Ship is off</span>
      <b className="font-semibold">Ship is off in this workroom</b>
      <p className="text-sm text-muted-foreground">
        {who ? `${who} turned it off. ` : null}
        Podster refuses new previews, releases, rollbacks, approvals and promotions to the Release branch, new custom domains and their checks, and changes to the release settings, the preview hostname and the app&apos;s variables, including when an agent asks. Turning Ship off takes nothing down. Nothing was unpublished or deleted: customers still get the live release, and the app, its domains, variables and history come back as they were when Ship is on again.
      </p>
      <p className="text-sm text-muted-foreground">A running preview stays up until it expires. It can&apos;t be updated while Ship is off, and a custom hostname stays connected but can&apos;t be changed or checked. Taking things down still works: the preview and a custom domain can be removed.</p>
      {waiting > 0 ? <p className="text-sm text-muted-foreground">{waiting === 1 ? "A release waits for approval." : `${waiting} releases wait for approval.`} It isn&apos;t cancelled, but it can&apos;t be approved while Ship is off. It can still be declined.</p> : null}
      {manages ? (
        <div>
          <Button kind="ink" asChild>
            <Link href={settingsHref(roomId, "general")} prefetch={false}>
              Turn Ship on in Settings
            </Link>
          </Button>
        </div>
      ) : (
        <p className="text-[13px] text-faint">Only the owner or a human admin can turn Ship on.</p>
      )}
    </section>
  );
}
