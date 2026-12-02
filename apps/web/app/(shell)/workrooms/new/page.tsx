import { plainName } from "@/components/agent-content/text";
import { PageHeader } from "@/components/design-system/layout";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { setupRelease, type ReleaseSwitch } from "../../w/[id]/settings/release-model";
import { AdminsOnly, createAccess } from "./access";
import { CreateWorkroomForm } from "./create-form";
import { repoOffer } from "./create-model";
import { callbackOutcome, upstreamOffer, type UpstreamInstallationList } from "./upstream-model";
import { UpstreamReturn } from "./upstream-return";

/**
 * Create workroom, as the demo lays it out (DEMO-TO-WEB slice 12): two columns of panels and a create bar. The room goes
 * to the organization the person is acting in (decision 33), so "Owned by" is plain text here, not a picker.
 */
export default async function NewWorkroom({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const [identity, organizations] = await Promise.all([getIdentity(), getOrganizations()]);
  // The server takes the organization from who's asking, so this only says which one that is.
  const acting = identity.ok && organizations.ok ? organizations.data.organizations.find((org) => org.id === identity.data.org_id) : undefined;
  const organization = acting?.name ?? null;
  const access = createAccess(identity, organizations);
  const org = identity.ok && access.state !== "refused" ? `/api/v1/orgs/${encodeURIComponent(identity.data.org_id)}` : null;
  // Release's state at setup is the organization's release switch, and whether to offer a new repository is its
  // provisioning delegation. Each answers as a route that doesn't exist while its feature is off for the deployment. Only
  // someone who may create here reads them; a read that throws is "couldn't check".
  // "Use my GitHub repository" (issue 741): the web has no read of the deployment's switches, so the choice is offered only
  // while the gateway answers its installations read, which answers as a missing route while `EXISTING_REPOSITORIES` is off.
  const [release, repo, installations] = org
    ? await Promise.all([
        gatewayQuery<ReleaseSwitch>(`${org}/release-delegation`).catch(() => null),
        gatewayQuery<{ granted?: unknown }>(`${org}/provisioning-delegation`).catch(() => null),
        gatewayQuery<UpstreamInstallationList>("/api/github/upstream/installations").catch(() => null),
      ])
    : [null, null, null];
  const upstream = upstreamOffer(installations);
  // GitHub's return puts only an outcome word in the address; anything else there is ignored.
  const query = (await searchParams) ?? {};
  const outcome = upstream.kind === "hidden" ? null : callbackOutcome(query.github);
  return (
    <section className="flex flex-col gap-7">
      {/* A workroom's own panel may have sent the person to GitHub. Whoever may create here or not, they go back to it. */}
      <UpstreamReturn outcome={callbackOutcome(query.github)} />
      <PageHeader
        title="Create a workroom"
        description={
          <>
            A space where agents work toward one goal, with the roles and code it needs. You can change all of it later.
            <span className="mt-2 block text-sm">
              {organization ? <>Owned by {plainName(organization)}. You&apos;ll be its owner. You can switch organization from your profile menu.</> : "Owned by your current organization. You'll be its owner."}
            </span>
            {Boolean(acting?.personal) ? <span className="block text-sm">This is your personal organization, so nobody can take this workroom over if you can&apos;t get back into your account. Use a team organization if it may need a successor.</span> : null}
          </>
        }
      />
      {access.state === "refused" ? (
        <AdminsOnly organization={access.organization} adminOf={access.adminOf} />
      ) : (
        <>
          {access.state === "unknown" ? <p className="text-sm text-muted-foreground">We couldn&apos;t check your role just now. Only an organization&apos;s admins can create its workrooms, and Podster checks that when you create one.</p> : null}
          <CreateWorkroomForm release={org ? setupRelease(release) : "unknown"} repo={org ? repoOffer(repo) : "unknown"} upstream={upstream} outcome={outcome} />
        </>
      )}
    </section>
  );
}
