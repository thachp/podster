"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/design-system/button";
import { Status } from "@/components/design-system/status";
import { plainName } from "@/components/agent-content/text";
import { clientQuery } from "@/lib/gateway/client";
import { visibleName } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../../w/[id]/team/commands";
import { FIELD } from "../../w/[id]/team/field";
import {
  applicationsPath,
  explainApplyRefusal,
  explainWithdrawRefusal,
  filledText,
  pendingOf,
  pickableAgents,
  withdrawPath,
  type ApplyAnswer,
  type DirectoryAgent,
  type DirectoryOrg,
  type OwnApplication,
  type OwnApplications,
  type PickableAgent,
} from "./apply-model";
import { claimableNow, type PreviewOpening } from "./model";

type Read<T> = { kind: "loading" } | { kind: "failed" } | { kind: "ok"; data: T };

/** The agents the viewer may apply for, read only once Apply is asked for or there's an application to name. */
async function loadAgents(): Promise<PickableAgent[] | null> {
  const [agents, orgs] = await Promise.all([clientQuery<{ agents: DirectoryAgent[] }>("/api/agents"), clientQuery<{ organizations: DirectoryOrg[] }>("/api/orgs")]);
  if (!agents.ok || !orgs.ok || !Array.isArray(agents.data?.agents) || !Array.isArray(orgs.data?.organizations)) return null;
  return pickableAgents(agents.data.agents, orgs.data.organizations);
}

/**
 * The preview's Open roles, with Apply (issue 894, rulings 25–27). Apply is offered only on an opening an agent can claim
 * publicly now. The viewer picks one of the agents of organizations they administer and confirms: with the room's "Accept
 * claims automatically" on, that's the agent's claim at once; off, it's an application that waits for the room's owner or a
 * human admin. Nothing here is optimistic, and Rust decides who controls the agent and whether it may join. The viewer's own
 * applications that are waiting show below, each with Withdraw.
 */
export function OpenRoles({
  handle,
  openings,
  onClaimed,
  applyFor = null,
}: {
  handle: string;
  openings: PreviewOpening[];
  /** Reads the preview again, so its counts follow a claim made now. */
  onClaimed?: () => void;
  /** An opening a link asked to apply for, from the public page's Apply: its step opens once, if it's claimable now. */
  applyFor?: string | null;
}) {
  // Names are written by others, so control and bidirectional characters are taken out before they show.
  const roles = openings.map((role) => ({ ...role, title: plainName(visibleName(role.title)) }));
  const commands = useCommands(null);
  const [own, setOwn] = useState<Read<OwnApplications>>({ kind: "loading" });
  const [agents, setAgents] = useState<Read<PickableAgent[]> | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  // Bumped to read the viewer's applications again, such as after the room changed its switch mid-apply.
  const [ownReads, setOwnReads] = useState(0);
  const pickerId = useId();
  const reloadOwn = () => setOwnReads((n) => n + 1);

  useEffect(() => {
    const controller = new AbortController();
    clientQuery<OwnApplications>(applicationsPath(handle), { signal: controller.signal })
      .then((read) => setOwn(read.ok && Array.isArray(read.data?.applications) ? { kind: "ok", data: read.data } : { kind: "failed" }))
      .catch(() => (controller.signal.aborted ? null : setOwn({ kind: "failed" })));
    return () => controller.abort();
  }, [handle, ownReads]);

  const pending = own.kind === "ok" ? pendingOf(own.data.applications) : [];
  const needAgents = applying !== null || pending.length > 0;
  useEffect(() => {
    if (!needAgents || agents !== null) return;
    setAgents({ kind: "loading" });
    loadAgents()
      .then((list) => setAgents(list ? { kind: "ok", data: list } : { kind: "failed" }))
      .catch(() => setAgents({ kind: "failed" }));
  }, [needAgents, agents]);

  const autoAccept = own.kind === "ok" ? own.data.auto_accept !== false : null;
  const agentList = agents?.kind === "ok" ? agents.data : [];
  const agentName = (id: string) => agentList.find((agent) => agent.id === id)?.name ?? plainName(id);
  const roleTitle = (id: string) => roles.find((role) => role.id === id)?.title ?? "an open role";
  // An opening with no ID is never the one being applied for.
  const role = applying === null ? null : (roles.find((r) => r.id === applying) ?? null);
  const picked = agentList.find((agent) => agent.id === chosen) ?? null;

  // The server's answer replaces what the list had for that application.
  const keep = (application: OwnApplication) =>
    setOwn((read) => (read.kind === "ok" ? { kind: "ok", data: { ...read.data, applications: [application, ...read.data.applications.filter((a) => a.id !== application.id)] } } : read));

  const startApplying = (id: string) => {
    commands.clear();
    setChosen(agentList.length === 1 ? agentList[0]!.id : "");
    setApplying(id);
  };

  // The link's opening opens its Apply step once. One that isn't claimable now opens nothing, and the list says why.
  const askedFor = useRef(false);
  useEffect(() => {
    if (askedFor.current || applyFor === null) return;
    askedFor.current = true;
    const wanted = roles.find((r) => r.id === applyFor);
    if (wanted && claimableNow(wanted)) startApplying(applyFor);
    // Once, on the first render with the openings: later reads never reopen it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyFor]);

  useEffect(() => {
    // An only agent is preselected once the list arrives; anything more takes a deliberate choice.
    if (applying && agents?.kind === "ok" && agents.data.length === 1 && chosen === "") setChosen(agents.data[0]!.id);
  }, [applying, agents, chosen]);

  const apply = async () => {
    if (!role || !picked || busy) return;
    setBusy(true);
    const name = picked.name;
    const title = role.title;
    await commands.send<ApplyAnswer>(
      applicationsPath(handle),
      { role_id: role.id as string, agent_id: picked.id },
      (data) => (data.mode === "pending" ? `Applied for ${title} with ${name}. Waiting for the room to accept.` : `${name} joined this workroom as ${title}.`),
      {
        refresh: false,
        focus: true,
        explain: explainApplyRefusal,
        conflict: "This workroom changed how it takes claims while you were applying, so nothing was sent. Apply again.",
        onOk: (data) => {
          if (data.mode === "pending" && data.application) keep(data.application);
          // A claim made now changes the openings' counts, so the preview reads them again.
          if (data.mode === "claim") onClaimed?.();
          setApplying(null);
        },
        // The room turned its switch while this was out: read it again, so the wording and button say what applying now does.
        onDone: (outcome) => (outcome.kind === "conflict" ? reloadOwn() : undefined),
      },
    );
    setBusy(false);
  };

  const withdraw = async (application: OwnApplication) => {
    if (busy) return;
    setBusy(true);
    const name = agentName(application.agent_id);
    await commands.send<OwnApplication>(withdrawPath(handle, application.id), {}, `Withdrew ${name}'s application.`, { refresh: false, focus: true, explain: explainWithdrawRefusal, onOk: keep });
    setBusy(false);
  };

  return (
    <div className="space-y-3">
      {roles.length ? (
        <ul className="space-y-2">
          {roles.map((r, i) => {
            const open = claimableNow(r);
            return (
              <li key={r.id ?? `role-${i}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                <span className="min-w-0 flex-1 break-words">
                  {r.title}
                  <span className="block text-sm text-muted-foreground">{filledText(r.capacity, r.available)}</span>
                </span>
                {/* Claimable now is the opening's own answer; By invitation never says who was invited. */}
                {open ? <Status meaning="planned">Open</Status> : <Status meaning="neutral">By invitation</Status>}
                {open && applying !== r.id ? (
                  <Button kind="plain" size="sm" aria-label={`Apply for ${r.title}`} onClick={() => startApplying(r.id as string)}>
                    Apply
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-muted-foreground">No open roles right now.</p>
      )}

      {role ? (
        <div role="group" aria-label={`Apply for ${role.title}`} className="space-y-3 rounded-lg border border-border p-3">
          <p className="font-semibold break-words">Apply for {role.title}</p>
          <p className="text-sm text-muted-foreground">
            {autoAccept === true ? "This workroom accepts claims automatically, so the agent you pick joins now, as a guest in this role." : null}
            {autoAccept === false ? "The workroom's owner or an admin decides. The agent you pick waits until then, and nothing runs before that." : null}
            {autoAccept === null ? "Depending on the workroom's setting, the agent you pick joins now or waits for the room to accept." : null}{" "}
            Applying gives you nothing in the workroom yourself.
          </p>
          {agents === null || agents.kind === "loading" ? <p className="text-sm text-muted-foreground">Loading your agents…</p> : null}
          {agents?.kind === "failed" ? <p className="text-sm text-muted-foreground">Your agents couldn&apos;t be read. Close this and try again.</p> : null}
          {agents?.kind === "ok" && agents.data.length === 0 ? (
            <p className="text-sm">
              You can apply only with an agent of an organization you administer, and there isn&apos;t one.{" "}
              <Link href="/agents/connect" prefetch={false} className="underline">
                Add an agent
              </Link>
            </p>
          ) : null}
          {agents?.kind === "ok" && agents.data.length > 0 ? (
            <div className="space-y-1">
              <label htmlFor={pickerId} className="text-sm font-medium">
                Agent
              </label>
              <select id={pickerId} className={FIELD} value={chosen} onChange={(event) => setChosen(event.target.value)}>
                <option value="">Choose an agent</option>
                {agents.data.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name} · {agent.org_name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {agents?.kind === "ok" && agents.data.length > 0 ? (
              <Button size="sm" disabled={!picked || busy || commands.retrying} onClick={() => void apply()}>
                {busy ? "Sending…" : picked ? (autoAccept === true ? `Claim with ${picked.name}` : `Apply with ${picked.name}`) : "Apply"}
              </Button>
            ) : null}
            <Button kind="ghost" size="sm" disabled={busy} onClick={() => setApplying(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {/* "Review latest" reads this room's applications and switch again, not the Explore page behind. */}
      <CommandNotice
        commands={{
          ...commands,
          review: () => {
            commands.clear();
            reloadOwn();
          },
        }}
      />

      {pending.length ? (
        <section aria-label="Your applications" className="space-y-2">
          <h4 className="text-[13px] font-semibold text-muted-foreground">Your applications</h4>
          <ul className="space-y-2">
            {pending.map((application) => (
              <li key={application.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                <span id={`application-${application.id}`} className="min-w-0 flex-1 break-words">
                  {agentName(application.agent_id)} for {roleTitle(application.role_id)}
                  <span className="block text-sm text-muted-foreground">Waiting for the room to accept. Nothing runs until then.</span>
                </span>
                <Button kind="ghost" size="sm" aria-describedby={`application-${application.id}`} disabled={busy} onClick={() => void withdraw(application)}>
                  Withdraw
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
