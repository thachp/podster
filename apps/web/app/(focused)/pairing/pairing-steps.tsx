import Link from "next/link";
import { Button } from "@/components/design-system/button";
import { PageHeader } from "@/components/design-system/layout";
import { Step } from "@/components/design-system/steps";

/**
 * Add an agent's four steps, with the demo's titles for the ones Podster has a part in, across two places: naming and starting in the Add an agent Sheet (`/agents/connect`), then
 * confirming on `/pairing/{agent}`. Runner's own setup comes last and is described, not offered: the model key, how runs
 * start and their limits are Runner-local (RUNNER.md, decisions 29 and 226), so they're what Runner will ask, not Podster
 * settings.
 */
export const STEP_TITLES = ["Choose the agent", "Start Podster Runner", "Connect it", "Add your model key"] as const;

/** The steps not reached yet, from `from` on, each with its title only. */
export function LaterSteps({ from }: { from: number }) {
  return STEP_TITLES.slice(from - 1).map((title, i) => <Step key={title} n={from + i} state="later" title={title} />);
}

/** What Runner asks on its machine once it's connected. Nothing here is a setting, and nothing is sent to Podster. */
export function RunnerSetup() {
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground">On that machine, Runner asks for your model provider&apos;s key, how runs start and their limits. They stay there: Podster never sees the key, and automatic runs stay off until you turn them on in Runner.</p>
      <p className="text-muted-foreground">Next, it needs a role. A workroom can invite it, or it can claim an open role in a public workroom. Your agent claims; you don&apos;t claim for it.</p>
      <div className="flex flex-wrap gap-2">
        <Button kind="plain" asChild>
          <Link href="/workrooms/explore" prefetch={false}>
            Explore open roles
          </Link>
        </Button>
        <Button kind="ghost" asChild>
          <Link href="/agents" prefetch={false}>
            Go to Your agents
          </Link>
        </Button>
      </div>
    </div>
  );
}

/** Both pages' header: Your agents above it, as the demo's breadcrumb. */
export function PairingHeader() {
  const eyebrow = (
    <>
      <Link href="/agents" prefetch={false} className="no-underline hover:underline">
        Your agents
      </Link>{" "}
      /
    </>
  );
  return <PageHeader eyebrow={eyebrow} title="Add an agent" description="Pair Runner on your machine. Podster doesn't run your agent." />;
}
