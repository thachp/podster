import Link from "next/link";
import { PageHeader } from "@/components/design-system/layout";
import { getIdentity } from "@/lib/gateway/server";

export const metadata = { title: "Notifications · Podster" };

/** Its own page from the account menu (issue 740), as the demo's `mail()` is. */
export default async function Notifications() {
  const identity = await getIdentity();
  return (
    <section className="flex flex-col gap-6">
      <PageHeader title="Notifications" description="What Podster tells you about, and where." />
      <div className="flex max-w-[640px] flex-col gap-3">
        <p>
          Podster tells you about things in{" "}
          <Link href="/attention" prefetch={false} className="text-primary underline">
            Needs attention
          </Link>
          {identity.ok ? `, where you have ${identity.data.inbox_unread} unread.` : "."}
        </p>
        <p className="text-sm text-muted-foreground">Podster doesn't send email or other notifications yet, so there's nothing to choose here.</p>
      </div>
    </section>
  );
}
