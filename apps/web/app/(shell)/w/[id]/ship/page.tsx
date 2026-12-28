import { ReadFailure } from "@/components/shell/read-failure";
import { Status } from "@/components/design-system/status";
import { SettingsList, SettingsRow } from "@/components/design-system/layout";
import { plainName } from "@/components/agent-content/text";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { isArchived, loadWorkroom } from "@/lib/workroom";
import type { GatewayResult } from "@/lib/gateway/result";
import { loadNames, loadTasks, orgNamesOf, orgRows } from "../tasks/load-tasks";
import { canCreateTask, roleOf } from "../tasks/task-model";
import { hostnameAvailability, releaseAvailability, type AppHostname, type ReleaseConfig } from "../settings/release-model";
import type { RepoGrant, RoomRepository } from "../settings/repository-model";
import type { RoomVisibilityValue } from "../settings/visibility-model";
import { settingsHref } from "../settings/settings-model";
import { ApprovalCard } from "../../../attention/release-approvals";
import { isRollback, parseApprovals, rollbackNames, type ApprovalItem } from "../../../attention/attention-model";
import { previewHostnameRead, previewRead, previewState } from "./preview-model";
import { PreviewSection } from "./preview-section";
import { AppDomain, PreviewHostname } from "./custom-domain";
import { ReleaseHistory, ReleaseStep } from "./release-step";
import { historyRead, NOTHING, parseReleaseList, releaseNow, type HistoryRead, type ReleaseNow } from "./release-history";
import { candidateOf } from "./candidate-model";
import { LiveBanner } from "./live-banner";
import { ReleaseFailed, ReleaseGoing, TakenOff } from "./release-progress";
import { ApprovedWork, Infrastructure, Step } from "./ship-steps";
import { ShipSections } from "./ship-sections";
import { ShareRepository } from "./share-repository";
import { ShipTaskSheet } from "./ship-task-sheet";
import { ShipLocked, ShipOffNotice, SHIP_OFF_DESCRIPTION } from "./ship-off";
import { PageHeader } from "@/components/design-system/layout";
import { LIVE_FAILED, PartFailed, SectionBoundary } from "./section-boundary";
import { roomAppRead } from "./room-app";
import { appEnvRead } from "./env-model";
import { EnvSection } from "./env-section";
import { appServicesRead } from "./services-model";
import { ServicesSection } from "./services-section";
import { StorageCleanup } from "./cleanup-notice";
import { branchesOf } from "./branches-model";
import { candidateHeads, promotionsRead, promotionView } from "./promotion-model";
import { PromotionSection } from "./promotion-section";
import { BranchesSection } from "./branches-section";
import { candidatePlan, holdsDeployGrant, liveNow, MAX_TASK_CHECKS, releasePlan, shipTaskOf, type ReleasePlan, type ShipTask } from "./ship-model";

/** A read that threw, such as a lost connection, is a failed read: its section says so, and the page still renders. */
const settled = <T,>(read: Promise<GatewayResult<T>>) => read.catch((): GatewayResult<T> => ({ ok: false, status: 0, code: "read_failed" }));

/**
 * Works out one part of the page from reads already made. If that throws on an answer it didn't expect, the part shows as a
 * failed read and the rest of Ship renders. The error is logged with the room's ID and the part's name only, never a body.
 */
function guarded<T>(workspace: string, part: string, work: () => T, fallback: T): T {
  try {
    return work();
  } catch (error) {
    console.error("ship_part_failed", { workspace, part, error: error instanceof Error ? error.name : "unknown" });
    return fallback;
  }
}

/** Enough finished tasks to choose a preview from. Past this, the newest are offered. */
const TASK_PAGES = 2;

/**
 * Ship (DEMO-TO-WEB.md slice 7; docs/m8-preview-plan.md section 10): Releases as three steps, approved work, the preview and
 * the release to customers, with Infrastructure and Settings beside them. Every control follows an API answer for this
 * viewer: the release configuration answers only the room's owner and admins as people, the grants read lists a person
 * their own deployment grant, the approvals list answers only those who may approve, and the preview read says what there
 * is. Rust decides every command again.
 *
 * Reads, at most: the room, the preview, the release configuration, visibility, the repository, two task pages, the
 * grants, the approvals, the custom domain, the preview's custom hostname, what the app is bound to, the room's releases, the app's variables, the release candidate,
 * the app's managed databases (issue 892, slice 4; it also carries the storage and cleanup window the full-database note shows), and the release status of the 8 newest finished tasks and the preview's own: 25,
 * and where a separate Release branch releases the room's promotions (issue 835, slice R5): 26, plus names and the agents list only
 * where an approval, a domain request or a database someone else added names someone.
 */
export default async function Ship({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const room = await loadWorkroom(id);
  const ws = encodeURIComponent(id);
  const archived = isArchived(room);
  // Ship off and locked in a room on an existing repository (issue 891): nothing of release is read or offered.
  if (room.ship_locked === true) {
    return (
      <div className="flex flex-col gap-7">
        <PageHeader title="Ship" description={SHIP_OFF_DESCRIPTION} />
        <ShipLocked />
      </div>
    );
  }
  const shipOff = room.ship_enabled === false;
  const [identity, previewAnswer, releaseConfig] = await Promise.all([getIdentity(), settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/preview`)), settled(gatewayQuery<ReleaseConfig>(`/api/v1/workspaces/${ws}/release-config`))]);
  const me = identity.ok ? identity.data.id : null;
  const read = previewRead(previewAnswer);
  const manages = releaseConfig.ok;
  const releaseAnswer = releaseAvailability(releaseConfig);
  // Release off for the deployment: its routes answer as missing to everyone, and there is nothing further to read.
  const releaseExists = !(releaseAnswer.kind === "off" && read.kind === "unavailable");

  const [visibility, repository, taskList, grantsRead, approvalsRead, hostnameRead, appRead, releasesRead, envAnswer, previewHostAnswer, candidateAnswer, servicesAnswer] = releaseExists
    ? await Promise.all([
        // The owner and admins read all of it, a person who is a member only the value (decision 275), and a guest nothing.
        settled(gatewayQuery<RoomVisibilityValue>(`/api/v1/workspaces/${ws}/visibility`)),
        settled(gatewayQuery<RoomRepository>(`/api/v1/workspaces/${ws}/repository`)),
        settled(loadTasks(gatewayQuery, id, "&status=completed&order=newest", TASK_PAGES)),
        settled(gatewayQuery<{ grants: RepoGrant[] }>(`/api/v1/workspaces/${ws}/repository/grants`)),
        manages ? settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/release-approvals`)) : null,
        manages && releaseAnswer.kind === "on" ? settled(gatewayQuery<AppHostname>(`/api/v1/workspaces/${ws}/app-hostname`)) : null,
        // What Podster bound to the live release (2026-11-29): the owner's and admins', as the configuration is.
        manages && releaseAnswer.kind === "on" ? settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/app`)) : null,
        // The room's release history (2026-11-29): each release the server lets this viewer see; a guest is refused.
        settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/releases`)),
        // The app's variables (decision 277): names, kinds and values for people in the room; a missing route while off.
        settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/app-env`)),
        // The preview's custom hostname, whole (M8 step 10): the owner's and admins' only, while previews are on, as its
        // read answers them. Everyone else sees its name and status on the preview read.
        manages && (read.kind === "read" || read.kind === "failed") ? settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/preview-hostname`)) : null,
        // The release candidate (issue 835, slice R3): where a release comes from, as the room and GitHub know it, and what
        // the live release carries, for step 1. Wherever release isn't off; the server answers whoever may list releases,
        // a member included, and refuses a guest.
        releaseAnswer.kind !== "off" ? settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/release-candidate`)) : null,
        // The app's managed databases (issue 892, slice 4; decision 279): binding names and states for people in the room,
        // never a database's name or ID; a missing route while release or `APP_SERVICES` is off.
        settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/app-services`)),
      ])
    : [null, null, null, null, null, null, null, null, null, null, null, null];

  const isPublic = visibility?.ok ? visibility.data.visibility === "public" : null;
  const fullName = repository?.ok ? (repository.data.repository?.full_name ?? null) : null;
  const finished = taskList?.ok ? taskList.data.tasks.filter((task) => task.status === "completed") : [];
  const serving = read.kind === "read" ? (read.preview?.serving ?? null) : null;

  // The release status of the newest finished tasks, and always the preview's own task, which says whether it is current.
  const checked = finished.slice(0, MAX_TASK_CHECKS).map((task) => ({ id: task.id, title: task.title }));
  // A preview of the release candidate a promotion made names no task (issue 835, slice R5).
  const servingTask = serving?.task_id ?? null;
  if (servingTask !== null && !checked.some((task) => task.id === servingTask)) {
    const own = finished.find((task) => task.id === servingTask);
    checked.push({ id: servingTask, title: own?.title ?? "" });
  }
  const statuses = releaseExists ? await Promise.all(checked.map((task) => settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/tasks/${encodeURIComponent(task.id)}/release-status`)))) : [];
  const shipTasks: ShipTask[] = [];
  let failedChecks = 0;
  checked.forEach((task, i) => {
    const parsed = shipTaskOf(task, statuses[i]);
    if (parsed) shipTasks.push(parsed);
    else failedChecks += 1;
  });
  const unchecked = Math.max(0, finished.length - MAX_TASK_CHECKS);

  // Promotion (issue 835, slice R5): only where a separate Release branch releases, for the owner and admins, who read the
  // configuration that names it. The room's promotions, and the candidate's two heads from the candidate read above.
  const branchConfig = releaseAnswer.kind === "on" ? releaseAnswer.data : null;
  const releasingFrom = branchConfig?.releasing_branch ?? null;
  const promoting = releaseExists && manages && branchConfig !== null && branchConfig.enabled && releasingFrom !== null && branchConfig.preview_branch !== null && releasingFrom !== branchConfig.preview_branch;
  const promotionsAnswer = promoting ? await settled(gatewayQuery<unknown>(`/api/v1/workspaces/${ws}/release-promotions`)) : null;

  const mayRelease = holdsDeployGrant(grantsRead, me);
  const envRead = appEnvRead(envAnswer);
  const servicesRead = appServicesRead(servicesAnswer);
  const serviceRows = servicesRead.kind === "read" ? servicesRead.services.services : [];
  const parsedApprovals = approvalsRead?.ok ? parseApprovals(approvalsRead.data) : null;
  // A rollback's dialog names the release it goes back to and the one served now, from the room's release list read above.
  const releaseList = releasesRead?.ok ? parseReleaseList(releasesRead.data) : null;
  const approvals: ApprovalItem[] = (parsedApprovals?.releases ?? []).map((release) => ({ workspace: id, workspaceName: room.name, release, ...(isRollback(release) ? { rollback: releaseList ? rollbackNames(release.id, releaseList.releases, releaseList.more) : { to: null, live: null } } : {}) }));
  const hostname = hostnameRead ? hostnameAvailability(hostnameRead) : null;
  const domainRequest = hostname !== null && typeof hostname === "object" ? hostname.request : null;
  const previewHost = previewHostAnswer ? previewHostnameRead(previewHostAnswer) : null;
  const previewHostRequest = previewHost?.kind === "read" ? previewHost.request : null;

  // Names only where something on the page names a person or an agent.
  const named = approvals.length > 0 || domainRequest !== null || previewHostRequest !== null || serviceRows.some((service) => service.added_by !== me);
  const orgs = named ? orgRows(await getOrganizations()) : [];
  const names = named ? await loadNames(gatewayQuery, orgs) : {};
  const nameOf = (who: string) => (who === me ? "you" : names[who] ? plainName(names[who]) : null);
  const requestedByName = domainRequest ? nameOf(domainRequest.requested_by) : null;
  const titles = Object.fromEntries(finished.map((task) => [task.id, task.title]));
  const shown = previewState(read.kind === "read" ? read.preview : null);
  const config = releaseAnswer.kind === "on" ? releaseAnswer.data : null;
  const history: HistoryRead | null = releasesRead ? guarded(id, "history", () => historyRead(releasesRead, shipTasks, taskList?.ok === false) ?? { kind: "failed" }, { kind: "failed" }) : null;
  const app = guarded(id, "app", () => roomAppRead(appRead), { kind: "failed" });
  // Where the release stands now (gap item 4, 2026-11-29): the live banner and the panels above the steps, from the same reads.
  // Null where working it out failed: then the banner's place says so, and the rest of Releases draws from nothing live.
  const nowRead = guarded<ReleaseNow | null>(id, "now", () => releaseNow(history, shipTasks, app), null);
  const now = nowRead ?? NOTHING;
  // What customers have: the room's live release, or else a checked task's served one, with the preview the server compared.
  const liveCommit = now.live?.release.commitSha ?? liveNow(shipTasks)?.release.commit_sha ?? null;
  // The tasks the live release carries, by the room's record (issue 951's staging check), only where the candidate read named
  // the very release Ship shows live: a member can't read promotions, so this is how step 1 knows a promotion carried work.
  const candidateRead = candidateOf(candidateAnswer);
  const carried = candidateRead?.liveReleaseId && candidateRead.liveReleaseId === now.live?.release.id ? candidateRead.liveTasks : undefined;
  const live = liveCommit ? { commitSha: liveCommit, serving, carried } : null;
  const taskPlan = guarded(id, "plan", () => releasePlan({ read, tasks: shipTasks, failedChecks: taskList?.ok === false ? failedChecks + 1 : failedChecks, isPublic, archived, env: envRead, live }), { kind: "unknown" });
  // A separate Release branch releases (issue 835, slice R5): a release is of its head, the candidate, never a task's merge.
  const plan: ReleasePlan = promoting ? guarded(id, "plan", () => candidatePlan(taskPlan, candidateHeads(candidateAnswer)?.sha ?? null, liveCommit, read), { kind: "unknown" }) : taskPlan;
  const mayGoBack = mayRelease && isPublic !== false && !archived;
  // Where a release comes from, on step 3, as before: only for the owner and admins, whose configuration read answers.
  const candidate = releaseAnswer.kind === "on" ? candidateRead : null;
  // The live release's name in History ("r12", as the demo says it), only where the server numbered it for this viewer.
  const liveRecord = candidate?.liveReleaseId && history && history.kind !== "failed" ? history.records.find((record) => record.id === candidate.liveReleaseId) : undefined;
  const liveName = liveRecord && liveRecord.number !== null ? `r${liveRecord.number}` : null;
  // Write a fix task goes to the Board's New task, shown only to whom the Board shows it: a person who is the owner, an admin
  // or a member, in a room that isn't archived. Display only: Rust decides the task again.
  const fixTaskHref = me && canCreateTask(roleOf(room as Parameters<typeof roleOf>[0], me)) && !archived ? `/w/${ws}/tasks` : null;

  const promotions = promotionsRead(promotionsAnswer);
  const heads = candidateHeads(candidateAnswer);
  const promotion =
    !promoting || !branchConfig?.preview_branch || !releasingFrom ? null : promotions?.kind !== "read" || heads === null ? (
      <ReadFailure />
    ) : (
      <PromotionSection
        roomId={id}
        view={guarded(id, "promotion", () => promotionView(promotions.promotions, heads), { kind: "none" })}
        preview={branchConfig.preview_branch}
        release={releasingFrom}
        previewing={serving?.commit_sha ?? null}
        repository={fullName}
        controls={!archived}
      />
    );

  const releases = !releaseExists ? (
    <Step n={1} id="ship-release" title="Release to customers">
      <ReleaseStep roomId={id} plan={{ kind: "unavailable" }} mayRelease={false} managesPreview={false} />
    </Step>
  ) : (
    <>
      {nowRead === null ? <PartFailed message={LIVE_FAILED} /> : <LiveBanner roomId={id} now={now} mayGoBack={mayGoBack} />}
      {now.going ? <ReleaseGoing going={now.going} /> : null}
      {now.failed ? <ReleaseFailed release={now.failed} live={now.live?.release ?? null} mayRelease={mayGoBack} fixTaskHref={fixTaskHref} /> : null}
      {now.takenOff ? <TakenOff release={now.takenOff} mayRelease={mayGoBack} fixTaskHref={fixTaskHref} /> : null}
      <Step n={1} id="ship-approved" title="Approved, not live yet">
        {taskList?.ok === false ? <ReadFailure /> : <ApprovedWork tasks={shipTasks} read={read} repository={fullName} failedChecks={failedChecks} unchecked={unchecked} live={live} />}
      </Step>
      <Step n={2} id="ship-preview" title="Preview" chip={read.kind === "read" ? <Status meaning={shown.meaning}>{shown.label}</Status> : undefined}>
        <PreviewSection roomId={id} read={read} manages={manages} archived={archived} repository={fullName} tasks={finished.map((task) => ({ id: task.id, title: task.title }))} taskTitles={titles} />
        {promotion}
      </Step>
      <Step n={3} id="ship-release" title="Release to customers">
        {approvalsRead && !approvalsRead.ok && approvalsRead.status !== 404 ? <ReadFailure /> : null}
        {approvals.length > 0 && me ? (
          <ul aria-label="Releases waiting for approval" className="flex flex-col gap-2">
            {approvals.map((item) => (
              <li key={item.release.id}>
                <ApprovalCard item={item} me={me} names={names} taskTitle={item.release.task_id ? titles[item.release.task_id] : undefined} />
              </li>
            ))}
          </ul>
        ) : null}
        <ReleaseStep roomId={id} plan={plan} mayRelease={mayRelease} managesPreview={manages} candidate={candidate} titles={titles} liveName={liveName} liveCommit={liveCommit} />
      </Step>
      {history ? <ReleaseHistory roomId={id} history={history} titles={titles} mayGoBack={mayGoBack} repository={fullName} /> : null}
    </>
  );

  // A full database's note and the owner's cleanup window (issue 892, rulings 93 and 99), from the services read above: nothing
  // more is read. Ship off doesn't stop it, so the off page shows it too, to the owner and admins only, as the demo does.
  const cleanup = servicesRead.kind === "read" ? <StorageCleanup roomId={id} services={servicesRead.services} manages={manages} archived={archived} liveHost={config?.default_host ?? null} now={Date.now()} /> : null;

  const infrastructure = (
    <Infrastructure
      cleanup={cleanup}
      defaultHost={config ? config.default_host : undefined}
      releaseOn={config ? config.enabled : releaseExists ? null : false}
      live={liveNow(shipTasks)}
      repository={fullName}
      settingsHref={config ? settingsHref(id, "code") : null}
      app={app}
      databases={serviceRows.filter((service) => service.state === "connected").map((service) => service.binding)}
      services={releaseExists ? <ServicesSection roomId={id} read={servicesRead} manages={manages} archived={archived} addedBy={Object.fromEntries(serviceRows.flatMap((service) => { const name = nameOf(service.added_by); return name ? [[service.added_by, name]] : []; }))} /> : null}
    />
  );

  // The Release branch (issue 835, slice R4): only where release is on with a repository, from the owner's and admins' read.
  const branches = guarded(id, "branches", () => branchesOf(config), null);
  const settings = (
    <>
      {branches ? <BranchesSection key={id} roomId={id} branches={branches} controls={manages && !archived} /> : null}
      <section aria-label="Environment variables" data-slot="panel" className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-5 py-4">
        <h2 className="text-sm font-semibold">Environment variables</h2>
        <p className="text-sm text-muted-foreground">What the app needs to run, on the live site and in previews.</p>
        <EnvSection roomId={id} read={envRead} manages={manages && !archived} />
      </section>
      <section aria-label="Domains" data-slot="panel" className="rounded-[14px] border border-border bg-surface px-5 py-2">
        <SettingsList>
          <SettingsRow label="App's custom domain" description="A name you control, mapped to the released app. Customers reach it there once a release is served.">
            <AppDomain roomId={id} hostname={hostname} controls={manages && !archived} requestedByName={requestedByName} />
          </SettingsRow>
          <SettingsRow label="Preview's custom hostname" description="Separate from the app's domain. Opening it needs access to this room.">
            <PreviewHostname roomId={id} read={read} hostname={previewHost} controls={manages && !archived} removable={manages} requestedByName={previewHostRequest ? nameOf(previewHostRequest.requested_by) : null} />
          </SettingsRow>
        </SettingsList>
      </section>
    </>
  );

  // Ship turned off (issue 891): what's live keeps serving, a release already going live finishes, and history is read-only.
  // Nothing here asks for a release, a preview, a rollback or an approval; Rust refuses each with `ship_off` anyway.
  if (shipOff) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="Ship" description={SHIP_OFF_DESCRIPTION} />
        {manages ? cleanup : null}
        {releaseExists ? nowRead === null ? <PartFailed message={LIVE_FAILED} /> : <LiveBanner roomId={id} now={now} mayGoBack={false} /> : null}
        {now.going ? <ReleaseGoing going={now.going} /> : null}
        <ShipOffNotice roomId={id} offBy={room.ship_off_by ?? null} offByName={room.ship_off_by_name ?? null} me={me} manages={room.policy_version !== null && !archived} waiting={approvals.length} />
        {/* Takedowns stay allowed while Ship is off (ruling 36): a waiting release can be declined, and the preview and the
            custom domains removed. Nothing here asks for, approves or changes anything that goes live. */}
        {approvals.length > 0 && me ? (
          <ul aria-label="Releases waiting for approval" className="flex flex-col gap-2">
            {approvals.map((item) => (
              <li key={item.release.id}>
                <ApprovalCard item={item} me={me} names={names} taskTitle={item.release.task_id ? titles[item.release.task_id] : undefined} declineOnly />
              </li>
            ))}
          </ul>
        ) : null}
        {releaseExists && read.kind === "read" && read.preview ? (
          <Step n={1} id="ship-preview" title="Preview" chip={<Status meaning={shown.meaning}>{shown.label}</Status>}>
            <PreviewSection roomId={id} read={read} manages={manages} archived={archived} repository={fullName} tasks={[]} taskTitles={titles} shipOff />
          </Step>
        ) : null}
        {manages && (domainRequest !== null || previewHostRequest !== null) ? (
          <section aria-label="Domains" data-slot="panel" className="rounded-[14px] border border-border bg-surface px-5 py-2">
            <SettingsList>
              {domainRequest !== null ? (
                <SettingsRow label="App's custom domain" description="Stays connected while Ship is off. It can be removed, not changed or checked.">
                  <AppDomain roomId={id} hostname={hostname} controls={false} removable requestedByName={requestedByName} />
                </SettingsRow>
              ) : null}
              {previewHostRequest !== null ? (
                <SettingsRow label="Preview's custom hostname" description="Stays connected while Ship is off. It can be removed, not changed or checked.">
                  <PreviewHostname roomId={id} read={read} hostname={previewHost} controls={false} removable requestedByName={nameOf(previewHostRequest.requested_by)} />
                </SettingsRow>
              ) : null}
            </SettingsList>
          </section>
        ) : null}
        {history ? <ReleaseHistory roomId={id} history={history} titles={titles} mayGoBack={false} repository={fullName} /> : null}
        {approvals.length > 0 && me ? <ShipTaskSheet me={me} names={names} orgNames={orgNamesOf(orgs)} /> : null}
      </div>
    );
  }

  return (
    <>
      <ShipSections
        description="Approved work goes to customers through the preview, so you release what you tried."
        sections={{ releases: <SectionBoundary>{releases}</SectionBoundary>, infrastructure: <SectionBoundary>{infrastructure}</SectionBoundary>, settings: <SectionBoundary>{settings}</SectionBoundary> }}
      />
      {repository?.ok ? <ShareRepository workspace={id} repository={repository.data} /> : null}
      {approvals.length > 0 && me ? <ShipTaskSheet me={me} names={names} orgNames={orgNamesOf(orgs)} /> : null}
    </>
  );
}
