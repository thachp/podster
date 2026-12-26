import Link from "next/link";
import { Info, Lock } from "lucide-react";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { EmptyState, Notice, PageHeader, Panel } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity } from "@/lib/gateway/server";
import { isArchived, loadWorkroom } from "@/lib/workroom";
import { settingsHref } from "../settings/settings-model";
import type { RoomVisibility } from "../settings/visibility-model";
import { membersOf, nameOf, roomPeopleNamesOf } from "../team/model";
import { DemoHostname } from "./demo-hostname";
import { demoHostnameRead } from "./hostname-model";
import { DemoAccess, DemoAccessLabel, DemoAccessScope, DemoGrants, DemoShowPicker, PublishFromMain, RevisionActions, SeedDesignNav } from "./design-controls";
import { day, DEMO_NOT_APP, grantsOf, mainHeadOf, type DemoMainHead, demoShowOf, demoUrl, designHref, failureText, isDraft, limitsText, mayBeCurrent, OFF_WHY, ONLY_MANAGERS, revisionChips, revisionFrom, revisionWhen, serves, shortBuild, shortCommit, shortRevision, shownIn, type Demo, type DemoRevision, type DesignSettings } from "./model";

type Search = Record<string, string | string[] | undefined>;

const REVISION_ID = /^drv_[0-9a-f]{32}$/;

function NotApp() {
  return (
    <Notice tone="info" role="note" className="flex items-start gap-2.5 text-[13.5px]">
      <Info aria-hidden className="mt-0.5 size-4 flex-none" />
      <span>{DEMO_NOT_APP}</span>
    </Notice>
  );
}

function Section({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-2.5">
      <h2 className="text-[13px] font-medium text-muted-foreground">{label}</h2>
      {children}
      {note ? <p className="text-[13px] text-faint">{note}</p> : null}
    </section>
  );
}

/** The one way to see a Demo: its own host, in a new tab, behind its own gate. Never framed or fetched here. */
function OpenDemo({ host, primary = false }: { host: string | null; primary?: boolean }) {
  const url = demoUrl(host);
  if (!url) return null;
  return (
    <Button asChild kind={primary ? "ink" : "plain"} size="sm">
      <a href={url} target="_blank" rel="noopener noreferrer">
        Open demo
      </a>
    </Button>
  );
}

/**
 * Design (issue 979, DESIGN-DEMO.md; the demo's `designPage()`): the room's Demo, clickable mockups from the linked
 * repository's `mockup/` folder. The current Demo, who can open it, its revisions with Make current and Retire, publishing
 * from main, the custom Demo hostname (slice G6; the owner's alone) and Demo grants. People only: the routes are person-only
 * for agents' sake, and the server names a host only to a viewer who may open it. A Demo opens on its own host, in a new
 * tab; the web never shows one inline. What to offer follows the server's answers; Rust decides every request again.
 */
export default async function Design({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Search> }) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const show = demoShowOf(query.show);
  const before = typeof query.before === "string" && REVISION_ID.test(query.before) ? `?before=${query.before}` : "";
  const base = `/api/v1/workspaces/${encodeURIComponent(id)}`;
  const [room, settingsRead, demoRead, identity] = await Promise.all([loadWorkroom(id), gatewayQuery<DesignSettings>(`${base}/design/settings`), gatewayQuery<Demo>(`${base}/demo${before}`), getIdentity()]);
  const roomName = plainName(room.name);

  // A deployment without Design answers 404 to both: the page says so plainly rather than showing a failure.
  if (!settingsRead.ok && settingsRead.status === 404) {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="Design" />
        <EmptyState>Design isn&apos;t available here yet.</EmptyState>
      </section>
    );
  }
  if (!settingsRead.ok || !demoRead.ok) {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="Design" />
        <ReadFailure />
      </section>
    );
  }
  const settings = settingsRead.data;
  const demo = demoRead.data;
  const head = "Clickable mockups from the repository's mockup/ folder. A designer's draft is reviewed on its task; the approved one can be made the workroom's Demo.";

  if (settings.locked) {
    return (
      <section className="flex flex-col gap-6">
        <SeedDesignNav roomId={id} on={false} />
        <PageHeader title="Design" description="Clickable mockups from the repository's mockup/ folder, published as this workroom's Demo." />
        <NotApp />
        <Panel className="flex flex-col gap-2.5 px-5 py-[18px]">
          <span role="status" className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <Lock aria-hidden className="size-3.5" />
            Off · locked
          </span>
          <p className="font-semibold">Design is off in workrooms on your own repository</p>
          <p className="text-muted-foreground">The mockups in your repository belong to your project, so Podster doesn&apos;t publish them as a Demo here. Agents can still change files in mockup/ in Podster&apos;s copy, and those changes reach you in the pull request like any other.</p>
          <p className="text-[13px] text-faint">Settings › General shows Design as off. It can&apos;t be turned on in a workroom on your own repository.</p>
        </Panel>
      </section>
    );
  }

  const admin = settings.can.switch;
  const off = !settings.enabled;
  const archived = isArchived(room);
  if (off && settings.changed_by === null && demo.revisions.length === 0 && !before) {
    return (
      <section className="flex flex-col gap-6">
        <SeedDesignNav roomId={id} on={false} />
        <PageHeader title="Design" description={`Design is off in ${roomName}.`} />
        <NotApp />
        <EmptyState>
          {admin ? (
            <>
              You or a human admin can turn Design on in{" "}
              <Link href={settingsHref(id)} prefetch={false} className="underline">
                Settings
              </Link>
              .
            </>
          ) : (
            "The owner or a human admin can turn Design on in Settings."
          )}{" "}
          Then a designer&apos;s clickable mockups, from the repository&apos;s mockup/ folder, can be reviewed and shared as this workroom&apos;s Demo. It doesn&apos;t need Ship.
        </EmptyState>
      </section>
    );
  }

  const me = identity.ok ? identity.data.id : "";
  const isOwner = me !== "" && me === room.owner;
  const members = membersOf(room);
  const mine = members.find((member) => member.principal_id === me);
  const guest = !isOwner && mine?.role === "guest";
  // Who may make it public (owner Q3): the owner always; a human admin only in a public room. The room's visibility also
  // picks the confirmation's words, so it's read for those who may change access; a failed read leaves it to the server.
  const visibility = admin ? await gatewayQuery<RoomVisibility>(`${base}/visibility`) : null;
  const roomPublic = visibility?.ok ? visibility.data.visibility === "public" : null;
  const mayPublic = isOwner || (admin && roomPublic !== false);
  // Who holds a Demo grant (the room's own people; a guest sees no grants), and the default branch's head for Publish from
  // main (who may publish, while Design is on). A failed read leaves the panel giving by name and Publish asking for a commit.
  const [grantsRead, headRead] = await Promise.all([
    guest ? null : gatewayQuery<unknown>(`${base}/demo/grants`),
    admin && !off && !archived ? gatewayQuery<DemoMainHead>(`${base}/demo/main-head`) : null,
  ]);
  const holders = grantsRead?.ok ? grantsOf(grantsRead.data) : null;
  const mainHead = headRead?.ok ? mainHeadOf(headRead.data) : null;
  // The custom Demo hostname's whole request is the owner's alone (G6 decision 1), so only the owner's page asks for it.
  const hostnameRead = isOwner ? demoHostnameRead(await gatewayQuery<unknown>(`${base}/demo-hostname`)) : null;
  const names = roomPeopleNamesOf(room);
  const kindOf = (principal: string) => members.find((member) => member.principal_id === principal)?.kind ?? (principal.startsWith("per_") ? "person" : undefined);
  const who = (principal: string) => (principal === me ? "You" : nameOf(principal, kindOf(principal), names));
  // A participant as the grants panel names them: "Name · role", or "· agent".
  const label = (member: { principal_id: string; kind?: string; role?: string }) => ({ id: member.principal_id, label: `${nameOf(member.principal_id, member.kind === "agent" ? "agent" : member.kind === "person" ? "person" : undefined, names)}${member.kind === "agent" ? " · agent" : member.role ? ` · ${member.role}` : ""}` });
  const taskHref = (task: string) => `/w/${encodeURIComponent(id)}/tasks?task=${encodeURIComponent(task)}`;
  // A revision's From, linked to its task where the read named one: "#key title · version N", as plain text.
  const from = (revision: DemoRevision) =>
    revision.source === "draft" && revision.task_id && revision.task_title ? (
      <Link href={taskHref(revision.task_id)} scroll={false} prefetch={false} className="underline">
        {revisionFrom(revision, plainName)}
      </Link>
    ) : (
      revisionFrom(revision, plainName)
    );
  // Members see what the owner and admins can do, greyed, with who can (the demo's tooltips). Off greys what off refuses.
  const manageWhy = !admin ? ONLY_MANAGERS : null;
  const current = demo.revisions.find((revision) => revision.id === demo.current_revision_id) ?? null;
  const shown = demo.revisions.filter(shownIn(show));
  const writable = !archived;

  const currentBody = demo.current_revision_id ? (
    <Panel className="flex flex-col gap-3 px-[18px] py-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <b className="min-w-[200px] flex-1 font-semibold">{current ? (current.source === "default_branch" ? "mockup/ from main" : "mockup/ from a design task") : "The current revision"}</b>
        <OpenDemo host={demo.host} primary />
      </div>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        {demo.host ? (
          <>
            <dt className="text-muted-foreground">Address</dt>
            <dd className="font-mono break-all">
              {demo.host}
              {/* The custom Demo hostname (slice G6) once it's active: it serves what the main address serves. Shown as text. */}
              {demo.custom_hostname?.setup_status === "active" && demoUrl(demo.custom_hostname.hostname) ? (
                <>
                  <br />
                  {demo.custom_hostname.hostname}
                </>
              ) : null}
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Revision</dt>
        <dd className="font-mono" title={demo.current_revision_id}>
          {shortRevision(demo.current_revision_id)}
        </dd>
        {current ? (
          <>
            <dt className="text-muted-foreground">Commit</dt>
            <dd className="font-mono">{shortCommit(current.commit_sha)}</dd>
            {current.build_id ? (
              <>
                <dt className="text-muted-foreground">Build</dt>
                <dd className="font-mono" title={current.build_id}>
                  {shortBuild(current.build_id)}
                </dd>
              </>
            ) : null}
          </>
        ) : null}
        {current && !guest ? (
          <>
            <dt className="text-muted-foreground">From</dt>
            <dd>{from(current)}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Access</dt>
        <dd>
          <DemoAccessLabel access={demo.access} version={demo.version} />
        </dd>
      </dl>
    </Panel>
  ) : (
    <EmptyState>Nothing is current, so the Demo&apos;s main address doesn&apos;t serve. {admin ? "Make an approved revision current, or publish from main." : "The owner or a human admin can make one current."}</EmptyState>
  );

  const revisionRow = (revision: DemoRevision) => (
    <li key={revision.id} className="flex flex-wrap items-start gap-2.5 border-b border-border py-3 last:border-b-0">
      <span className="flex min-w-0 flex-[1_1_260px] flex-col gap-0.5">
        <span className="font-mono text-[13px]" title={revision.id}>
          {shortRevision(revision.id)}
        </span>
        <span className="text-[13.5px]">
          {from(revision)}
        </span>
        <span className="text-[12.5px] text-faint">
          <span className="font-mono">{shortCommit(revision.commit_sha)}</span>
          {revision.build_id ? (
            <>
              {" · "}
              <span className="font-mono" title={revision.build_id}>
                {shortBuild(revision.build_id)}
              </span>
            </>
          ) : null}
          {" · "}
          {revisionWhen(revision)}
        </span>
        {revision.state === "failed" ? (
          <span className="text-[13px] text-muted-foreground">
            {failureText(revision.failure_code)} {revision.failure_code ? <span className="font-mono">{revision.failure_code}</span> : null}
          </span>
        ) : null}
        {isDraft(revision) && revision.state === "served" && revision.host ? <span className="text-[12.5px] text-faint">A draft is always Room only, whatever the Demo&apos;s access setting.</span> : null}
      </span>
      <span className="flex flex-wrap items-center justify-end gap-2">
        {revisionChips(revision, demo.current_revision_id).map((chip) => (
          <Status key={chip.text} meaning={chip.meaning}>
            {chip.text}
          </Status>
        ))}
        {serves(revision) ? <OpenDemo host={revision.host} /> : null}
        {serves(revision) && writable ? <RevisionActions roomId={id} revision={{ id: revision.id, commit: revision.commit_sha, build: revision.build_id }} current={demo.current_revision_id === revision.id} mayCurrent={mayBeCurrent(revision)} why={manageWhy} currentWhy={off ? OFF_WHY : null} hadCurrent={demo.current_revision_id !== null} mainHost={demo.host} /> : null}
      </span>
    </li>
  );

  return (
    // Keyed by the room, so one room's answered access never shows in another's.
    <DemoAccessScope key={id}>
      <section className="flex flex-col gap-6">
        <SeedDesignNav roomId={id} on={settings.enabled} />
        <PageHeader title="Design" description={head} actions={writable && !guest ? <PublishFromMain roomId={id} why={manageWhy ?? (off ? OFF_WHY : null)} head={mainHead} /> : null} />
        <NotApp />
        {off ? (
          <Panel className="flex flex-col gap-2.5 px-5 py-[18px]">
            <p role="status" className="font-semibold">
              Design is off in this workroom
            </p>
            <p className="text-muted-foreground">
              {settings.changed_by ? `${who(settings.changed_by)} turned it off. ` : ""}Podster refuses new publishing, making a revision current, making the Demo public, giving grants and changes to the hostname, including when an agent asks. Turning Design off takes nothing down:{" "}
              {demo.current_revision_id ? "the current Demo keeps serving until someone retires it." : "nothing is current, and approved revisions keep serving until someone retires them."} Retiring a revision, making the Demo Room only, taking back a grant and removing the hostname still work.
            </p>
            {admin ? (
              <div>
                <Button asChild kind="plain" size="sm">
                  <Link href={settingsHref(id)} prefetch={false}>
                    Turn Design on in Settings
                  </Link>
                </Button>
              </div>
            ) : null}
          </Panel>
        ) : null}
        {room.ship_enabled === false ? <Notice tone="info">Ship is off in this workroom. Design doesn&apos;t use Ship, so Demos still publish and serve.</Notice> : null}
        <Section label="Current Demo" note="One main address serves one revision. Making another current never changes what an earlier, approved revision's own address serves.">
          {currentBody}
        </Section>
        <Section label="Who can open it" note="Making it public is its own step, confirmed here.">
          <DemoAccess
            key={id}
            roomId={id}
            access={demo.access}
            version={demo.version}
            mayRoom={admin && writable}
            mayPublic={mayPublic && admin && !off && writable}
            publicWhy={off ? OFF_WHY : !admin ? ONLY_MANAGERS : "In a private workroom only the owner can make the Demo public"}
            privateRoom={roomPublic !== true}
            mainHost={demo.host}
            currentCommit={current ? current.commit_sha : null}
            publicSince={demo.access === "public" && demo.access_set_by && typeof demo.access_set_at === "number" ? `Public since ${day(demo.access_set_at)}, set by ${who(demo.access_set_by)}.` : null}
          />
        </Section>
        {guest ? null : (
          <Section label="Revisions" note="Each is a fixed copy of mockup/ at one commit, on its own address. Only static files are served: no code, variables, secrets or data.">
            <div className="flex justify-end">
              <DemoShowPicker roomId={id} value={show} />
            </div>
            <Panel className="px-[18px]">
              {shown.length > 0 ? (
                <ul aria-label="Revisions" className="flex flex-col">
                  {shown.map(revisionRow)}
                </ul>
              ) : (
                <p className="py-3 text-faint">{demo.revisions.length === 0 ? "No revisions yet." : "Nothing here."}</p>
              )}
            </Panel>
            {demo.next_before ? (
              <Link href={`${designHref(id, show)}${show === "all" ? "&" : "?"}before=${encodeURIComponent(demo.next_before)}`} prefetch={false} className="text-sm underline">
                Older revisions
              </Link>
            ) : null}
            <p className="text-[13px] text-faint">{limitsText(demo)}</p>
          </Section>
        )}
        {guest ? null : (
          <Section label="Custom hostname" note="One per workroom, separate from the live site's and the preview's. The owner proves they own it with a TXT record.">
            <DemoHostname roomId={id} owner={isOwner} read={hostnameRead} view={demo.custom_hostname} off={off} writable={writable} requestedByName={hostnameRead?.kind === "read" && hostnameRead.request ? who(hostnameRead.request.requested_by) : null} />
          </Section>
        )}
        {guest ? null : (
          <Section label="Demo grants" note="A grant lets its holder publish drafts from a design task they've accepted, and nothing else: no release, preview, merge or repository access.">
            <DemoGrants
              roomId={id}
              people={members.filter((member) => member.principal_id !== room.owner).map(label)}
              holders={holders ? holders.map((grant) => ({ ...label(members.find((member) => member.principal_id === grant.principal_id) ?? { principal_id: grant.principal_id, kind: kindOf(grant.principal_id) }), given: `given by ${who(grant.granted_by)}, ${day(grant.granted_at)}` })) : null}
              mayGive={admin && !off && writable}
              mayTake={admin && writable}
              giveWhy={manageWhy ?? OFF_WHY}
            />
          </Section>
        )}
      </section>
    </DemoAccessScope>
  );
}
