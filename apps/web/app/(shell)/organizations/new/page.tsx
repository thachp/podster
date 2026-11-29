import { PageHeader } from "@/components/design-system/layout";
import { CreateOrganization } from "./create-organization";

/**
 * Create an organization (DEMO-TO-WEB.md slice 12, after `apps/demo`'s `orgNew()` at `efda2c06`), its own page. It asks for
 * the name only: the web address, website and logo are "not now" (decision 260). Anyone signed in may create one, and the
 * gateway makes them its first admin. It reads nothing beyond the shell's own reads.
 */
export default function NewOrganization() {
  return (
    <section className="flex max-w-[860px] flex-col gap-7">
      <PageHeader title="Create an organization" description="For a team, a business or a client. You already have Personal for work that's just yours." />
      <CreateOrganization />
    </section>
  );
}
