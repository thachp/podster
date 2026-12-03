"use client";

import { useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { useEarlyInput } from "@/hooks/use-early-input";
import { CommandNotice, useCommands } from "../w/[id]/team/commands";
import { ConfirmAction } from "../w/[id]/team/confirm-action";
import { FIELD } from "../w/[id]/team/field";
import { explainAppRefusal, explainOperatorRefusal, explainRecheckRefusal, reasonLabel, REASONS, recheckSaid, ROOM_ID, type QueuedReport, type RecheckAnswer } from "./model";

// A lift may answer with no reason.
type Answer = { suspended: boolean; reason: string | null };

/**
 * One operator action, with its own command state, so one action's pending answer never replaces another's. The operator
 * routes don't honor idempotency keys yet (owed from step 10, L6), so Try again after a lost answer sends the action again.
 * Each sets a state rather than toggling it, so a second send ends the same way, but it's recorded twice.
 */
function Action({ label, destructive, title, description, confirm, path, reason, success, explain = explainOperatorRefusal }: { label: string; destructive?: boolean; title: string; description: string; confirm: string; path: string; reason: string; success: (answer: Answer) => string; explain?: (code: string, status: number) => string }) {
  const commands = useCommands(null);
  const after = useRef<HTMLDivElement>(null);
  return (
    <div className="space-y-1">
      <ConfirmAction
        label={label}
        variant={destructive ? "destructive" : "outline"}
        destructive={destructive}
        disabled={commands.retrying || reason === ""}
        title={title}
        description={description}
        confirm={confirm}
        action={() => commands.send<Answer>(path, { reason }, success, { explain })}
        focusAfter={after}
      />
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
    </div>
  );
}

function ReasonPicker({ value, onChange, label, empty }: { value: string; onChange: (value: string) => void; label: string; empty?: string }) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <select id={id} className={`${FIELD} w-auto`} value={value} onChange={(event) => onChange(event.target.value)}>
        {empty ? <option value="">{empty}</option> : null}
        {REASONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

const said = (what: string) => (answer: Answer) => `${what} ${answer.suspended ? "suspended" : "no longer suspended"}${answer.reason ? `, for ${reasonLabel(answer.reason).toLowerCase()}` : ""}.`;

const initialReason = (reason: string) => (REASONS.some((r) => r.value === reason) ? reason : "other");

/**
 * An operator's actions on one report. The room is found from the report on the server, so they work whatever its handle
 * is now. The agent is only the one the reporter named, which nothing checked, so its reason starts empty and is the
 * operator's own choice.
 */
export function OperatorActions({ report }: { report: Pick<QueuedReport, "id" | "agent_id" | "reason"> & { handle: string } }) {
  const [roomReason, setRoomReason] = useState(initialReason(report.reason));
  const [agentReason, setAgentReason] = useState("");
  const base = "/api/v1/moderation";
  const room = `${base}/reports/${encodeURIComponent(report.id)}`;
  const named = `the workroom reported in ${report.id} (${report.handle})`;
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <ReasonPicker label="Reason recorded for the workroom" value={roomReason} onChange={setRoomReason} />
        <div className="flex flex-wrap items-start gap-2">
          <Action
            label="Suspend workroom"
            destructive
            title={`Suspend ${named}?`}
            description={`Its public page answers not found, it leaves Explore and public claims are refused. Its owner sees "Suspended by Podster" and the reason (${reasonLabel(roomReason)}), and can't publish it again until it's lifted. Nothing inside the workroom changes.`}
            confirm="Suspend"
            path={`${room}/suspend-room`}
            reason={roomReason}
            success={said("Workroom")}
          />
          <Action label="Lift workroom suspension" title={`Lift the suspension of ${named}?`} description="If it's still public, its page answers again and it's back in Explore." confirm="Lift" path={`${room}/lift-room`} reason={roomReason} success={said("Workroom")} />
        </div>
      </div>
      {report.agent_id ? (
        <div className="space-y-2">
          <ReasonPicker label="Reason recorded for the agent" value={agentReason} onChange={setAgentReason} empty="Choose a reason" />
          <div className="flex flex-wrap items-start gap-2">
            <Action
              label="Suspend agent's public claims"
              destructive
              title={`Suspend the public claims of ${report.agent_id}, the agent named in ${report.id}?`}
              description="The reporter named this agent, and nothing has checked that it was in the workroom or did anything. Every public claim it makes is refused. Claims it already holds, and work it was invited to, stay."
              confirm="Suspend"
              path={`${base}/agents/${encodeURIComponent(report.agent_id)}/suspend`}
              reason={agentReason}
              success={said("Agent's public claims")}
            />
            <Action
              label="Lift agent's suspension"
              title={`Lift the public claims suspension of ${report.agent_id}, the agent named in ${report.id}?`}
              description="The reporter named this agent, and nothing has checked it. It can claim publicly again, where its organization allows it."
              confirm="Lift"
              path={`${base}/agents/${encodeURIComponent(report.agent_id)}/lift`}
              reason={agentReason}
              success={said("Agent's public claims")}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * An operator's actions on an app's report (M6 step 10). An app's report names a host and no room, so the room actions,
 * which find the room from the report, would answer `not_found`. These act on the host the reporter named, by the
 * routes M6 step 4(a) built: an app's default host is that app, and a custom hostname is held apart from any room.
 */
export function AppActions({ report }: { report: Pick<QueuedReport, "id" | "reason"> & { host: string } }) {
  const [reason, setReason] = useState(initialReason(report.reason));
  const path = `/api/v1/moderation/app-hosts/${encodeURIComponent(report.host)}`;
  const named = `the app host reported in ${report.id} (${report.host})`;
  return (
    <div className="space-y-2">
      <ReasonPicker label="Reason recorded for the app" value={reason} onChange={setReason} />
      <div className="flex flex-wrap items-start gap-2">
        <Action
          label="Suspend app host"
          destructive
          title={`Suspend ${named}?`}
          description={`If it's an app's own host, that app stops serving and its room can't release while this holds. If it's a custom hostname, no room can serve or claim it while this holds, and the room's app keeps its own host. It's recorded with the reason (${reasonLabel(reason)}). Nothing inside the workroom changes.`}
          confirm="Suspend"
          path={`${path}/suspend`}
          reason={reason}
          success={said("App host")}
          explain={explainAppRefusal}
        />
        <Action
          label="Lift app host suspension"
          title={`Lift the suspension of ${named}?`}
          description="Lifting restores nothing: the host stays unserved until its room releases again, or claims the custom hostname again."
          confirm="Lift"
          path={`${path}/lift`}
          reason={reason}
          success={said("App host")}
          explain={explainAppRefusal}
        />
      </div>
    </div>
  );
}

/**
 * An operator's repository recheck (M5 step 7b), by a workroom's ID. The room reads its repository's protections back:
 * a degraded link becomes ready only if they're exactly right, and a ready one that isn't becomes degraded. The API decides
 * who may and answers the link's status, which is said here as it came. One intent has one idempotency key, so Try again
 * after a lost answer gets the first answer.
 */
export function RepositoryRecheck() {
  const early = useEarlyInput();
  const id = useId();
  const [room, setRoom] = useState("");
  const commands = useCommands(null);
  const after = useRef<HTMLDivElement>(null);
  const trimmed = room.trim();
  const wrong = trimmed !== "" && !ROOM_ID.test(trimmed);
  return (
    <form ref={early} className="space-y-2" onSubmit={(event) => event.preventDefault()}>
      <div className="space-y-1">
        <label htmlFor={id} className="block text-sm font-medium">
          Workroom ID
        </label>
        <Input id={id} className="max-w-md font-mono" value={room} aria-invalid={wrong} aria-describedby={`${id}-help`} autoComplete="off" spellCheck={false} onChange={(event) => setRoom(event.target.value)} />
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {wrong ? "That isn't a workroom ID. It's ws_ and 32 characters, 0 to 9 and a to f." : "The workroom's internal ID, such as ws_…"}
        </p>
      </div>
      <ConfirmAction
        label="Recheck repository"
        disabled={commands.retrying || !ROOM_ID.test(trimmed)}
        title={`Recheck the repository of ${trimmed}?`}
        description="Its repository's protections are read back from GitHub. A degraded link becomes ready only if they're exactly right. A ready link that isn't becomes degraded, and agents' tokens for it are revoked. It's recorded as your action."
        confirm="Recheck"
        action={() => commands.send<RecheckAnswer>(`/api/v1/moderation/repositories/${encodeURIComponent(trimmed)}/recheck`, {}, recheckSaid, { explain: explainRecheckRefusal, refresh: false })}
        focusAfter={after}
      />
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
    </form>
  );
}
