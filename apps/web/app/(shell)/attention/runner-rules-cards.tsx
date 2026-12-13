"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { plainName } from "@/components/agent-content/text";
import { CommandLine } from "@/components/design-system/bits";
import { Button } from "@/components/design-system/button";
import { Callout, DecisionCard } from "@/components/design-system/decision-card";
import { textNameOf, type Names } from "../w/[id]/tasks/task-model";
import { rulesTitle } from "../w/[id]/settings/runner-rules-model";
import { joinNames, RUNNER_UPDATE_COMMAND, type RulesAttention, type RulesCard } from "./runner-rules-today";

const roomHref = (workspace: string) => `/w/${encodeURIComponent(workspace)}`;
const agentHref = (agent: string) => `/agents?agent=${encodeURIComponent(agent)}`;
const linkClass = "rounded-sm text-sm text-foreground underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/**
 * The agents a card names, each opening its sheet in Your agents, where its rules in that room show; and the room. The demo's
 * cards have no links; these only open what the viewer can already open. A controller can be outside the room its agent
 * works in (an admin of the agent's organization, in another organization's room), so the room is a link only when the
 * viewer's own listing has it, and plain text otherwise.
 */
function CardLinks({ card, agentNames, roomName, inRoom }: { card: RulesCard; agentNames: string[]; roomName: string; inRoom: boolean }) {
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-1">
      {card.agents.map((agent, index) => (
        <Link key={agent} href={agentHref(agent)} prefetch={false} className={linkClass}>
          {agentNames[index]}
        </Link>
      ))}
      {inRoom ? (
        <Link href={roomHref(card.workspace)} prefetch={false} className={linkClass} aria-label={`Open ${roomName}`}>
          {roomName}
        </Link>
      ) : (
        <span className="text-sm">{roomName}</span>
      )}
    </p>
  );
}

/**
 * Today's Runner rules cards (issue 1046), the demo's `rpCard` and `rpHoldCard`, one per room. The rows are the API's answer
 * for the viewer as the agents' controller; nothing here decides who's held. Room names and agent names are text only.
 */
export function RunnerRulesCards({ cards, me, names, roomNames }: { cards: RulesCard[]; me: string; names: Names; roomNames: Record<string, string> }) {
  return (
    <>
      {cards.map((card) => {
        const roomName = plainName(card.workspaceName ?? roomNames[card.workspace] ?? "") || "A workroom";
        const agentNames = card.agents.map((agent) => textNameOf(agent, me, names));
        // The viewer's own listing (or a room read that answered) names only rooms they're in.
        const inRoom = Object.hasOwn(roomNames, card.workspace);
        return card.kind === "failed" ? <CouldntApply key={`rules:${card.workspace}:failed`} card={card} roomName={roomName} agentNames={agentNames} inRoom={inRoom} /> : <Held key={`rules:${card.workspace}:held`} card={card} roomName={roomName} agentNames={agentNames} inRoom={inRoom} />;
      })}
    </>
  );
}

/** The demo's `rpCard`: it needs the person, so it's orange. "I updated" reads Today again; Runner confirms on its own. */
function CouldntApply({ card, roomName, agentNames, inRoom }: { card: RulesCard; roomName: string; agentNames: string[]; inRoom: boolean }) {
  const router = useRouter();
  const invalid = card.code === "rules_invalid";
  return (
    <Callout kind={`Your agents can't run in ${roomName}`}>
      <b className="font-semibold">{invalid ? "Runner found the rules invalid" : "Runner needs an update"}</b>
      <span className="text-[13.5px] text-muted-foreground">
        {invalid
          ? `${rulesTitle(null, card.revision)}, couldn't be applied: its Runner found them invalid. Nothing runs there on its machine until that's fixed. Your other workrooms carry on.`
          : `${rulesTitle(null, card.revision)}, use something its Runner doesn't know. Nothing runs there on its machine until you update. Your other workrooms carry on.`}
      </span>
      <CardLinks card={card} agentNames={agentNames} roomName={roomName} inRoom={inRoom} />
      {invalid ? null : (
        <>
          <CommandLine command={RUNNER_UPDATE_COMMAND} label="the command to update Runner" />
          <div>
            <Button kind="ink" onClick={() => router.refresh()}>
              I updated
            </Button>
          </div>
        </>
      )}
    </Callout>
  );
}

/** The demo's `rpHoldCard`: quiet (no shadow, the planned dot), since its Runner confirms on its own at its next check-in. */
function Held({ card, roomName, agentNames, inRoom }: { card: RulesCard; roomName: string; agentNames: string[]; inRoom: boolean }) {
  return (
    <DecisionCard
      small
      quiet
      needsYou={false}
      kind={`${joinNames(agentNames)} can't accept tasks in ${roomName} yet`}
      title={`The Runner rules changed · revision ${card.revision}`}
      detail={
        <div className="flex flex-col gap-1">
          <p className="break-words">
            Podster refuses new tasks there (<span className="font-mono">runner_rules_pending</span>) until your Runner confirms this revision. It does that at its next check-in while Runner is running. Work already accepted waits for the new rules.
          </p>
          <CardLinks card={card} agentNames={agentNames} roomName={roomName} inRoom={inRoom} />
        </div>
      }
    />
  );
}

/**
 * What keeps the cards from being whole, said quietly: the demo has no words for it. Nothing while the rules are off. The
 * read answers across rooms and doesn't say which rooms are missing, so on a Today scoped to one room these say they're
 * about the person's workrooms and may or may not include this one, rather than reading as this room's.
 */
export function RunnerRulesNotes({ rules, roomScoped = false }: { rules: RulesAttention | undefined; roomScoped?: boolean }) {
  if (!rules || rules.state === "off") return null;
  if (rules.state === "failed") return <p className="text-sm text-muted-foreground">Couldn&apos;t check whether Runner rules are holding any of your agents.</p>;
  return (
    <>
      {rules.incomplete ? (
        <p className="text-sm text-muted-foreground">
          {roomScoped ? "Some of your workrooms didn't answer, so Runner rules holding your agents there may be missing. Today can't tell whether this workroom is one of them." : "Some workrooms didn't answer, so Runner rules holding your agents there may be missing."}
        </p>
      ) : null}
      {rules.truncated ? (
        <p className="text-sm text-muted-foreground">
          {roomScoped ? "Checked Runner rules in your first workrooms only, so some agents they hold may be missing. Today can't tell whether this workroom was checked." : "Checked Runner rules in your first workrooms only, so some agents they hold may be missing."}
        </p>
      ) : null}
    </>
  );
}
