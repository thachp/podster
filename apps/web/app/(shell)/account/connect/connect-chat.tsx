"use client";

import Link from "next/link";
import { useState } from "react";
import { CommandLine } from "@/components/design-system/bits";
import { ButtonGroup } from "@/components/design-system/controls";
import { Notice, Panel } from "@/components/design-system/layout";

type Assistant = "claude" | "chatgpt" | "grok";

const ASSISTANTS: { value: Assistant; label: string; steps: string }[] = [
  { value: "claude", label: "Claude", steps: "In Claude, open Settings › Connectors › Add custom connector, and paste the address." },
  { value: "chatgpt", label: "ChatGPT", steps: "In ChatGPT, open Settings › Apps & Connectors, turn on developer mode, then create a connector and paste the address." },
  { value: "grok", label: "Grok", steps: "In Grok, add a remote MCP server and paste the address." },
];

/**
 * The demo's illustration of a chat, fixed text written here. It is never read from Podster, so it can't be mistaken for the
 * person's rooms or tasks, and its "links" are inert text: the real assistant's replies come from the gateway's MCP tools.
 */
const EXAMPLE: { from: "you" | "assistant"; text: string; link?: string }[] = [
  { from: "you", text: "what needs me in the order tracker?" },
  {
    from: "assistant",
    text: "Two things. #18 “Track customer orders in one place” is ready for review, and Coding Agent asks whether “today” should use the shop's time zone or UTC.",
  },
  { from: "you", text: "tell it shop's time zone, and approve 18" },
  { from: "assistant", text: "Sent your answer to Coding Agent: shop's time zone. Approving #18 needs you in Podster.", link: "Open the approval" },
];

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-4 border-b border-border px-5 py-[18px] last:border-b-0">
      <span aria-hidden className="grid size-[26px] flex-none place-items-center rounded-full border-[1.5px] border-border text-xs font-semibold text-muted-foreground">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <h2 className="font-semibold">{title}</h2>
        {children}
      </div>
    </li>
  );
}

function SectionLabel({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="text-xs font-semibold tracking-wide text-faint uppercase">
      {children}
    </h2>
  );
}

/**
 * The person's own chat assistant over MCP, as the demo lays it out: setup on the left, a labelled example on the right, one
 * column on narrow screens. Only the gateway's public address is shown: the assistant gets its access by sending the person
 * to Podster's consent page, so nothing here holds or shows a token.
 */
export function ConnectChat({ mcpAddress, canApprove }: { mcpAddress: string; canApprove: boolean }) {
  const [assistant, setAssistant] = useState<Assistant>("claude");
  const chosen = ASSISTANTS.find((item) => item.value === assistant) ?? ASSISTANTS[0];
  return (
    <div className="grid items-start gap-7 min-[901px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <section aria-label="Set up" className="flex min-w-0 flex-col gap-[22px]">
        {canApprove ? null : (
          <Notice tone="info" role="note">
            Only an organization&apos;s admins can approve a connection. You can add the address, then ask one of your admins to approve it.
          </Notice>
        )}
        <Panel label="Steps">
          <ol>
            <Step number={1} title="Copy Podster's address">
              <CommandLine command={mcpAddress} label="MCP server address" />
            </Step>
            <Step number={2} title="Add it to your assistant">
              <div>
                <ButtonGroup label="Assistant" items={ASSISTANTS} value={assistant} onChange={setAssistant} size="lg" />
              </div>
              <p className="text-muted-foreground">{chosen.steps}</p>
              <p className="text-sm text-faint">Other assistants that support MCP with sign-in work too.</p>
            </Step>
            <Step number={3} title="Approve it in Podster">
              <p className="text-muted-foreground">Your assistant sends you here to sign in. Choose the organization, name the agent and approve it once.</p>
            </Step>
          </ol>
        </Panel>
        <section aria-labelledby="connect-status" className="flex flex-col gap-2.5">
          <SectionLabel id="connect-status">Status</SectionLabel>
          <Panel className="px-[18px] py-[13px]">
            <p>This page doesn&apos;t track a connection.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Once you approve it, your assistant appears under{" "}
              <Link href="/agents" prefetch={false} className="underline underline-offset-4">
                Your agents
              </Link>{" "}
              as an agent, with whether it&apos;s connected. Your organization&apos;s admins can disconnect it there.
            </p>
          </Panel>
        </section>
        <section aria-labelledby="connect-what" className="flex flex-col gap-2.5">
          <SectionLabel id="connect-what">What it can do</SectionLabel>
          <Panel className="px-[18px] py-1">
            <ul className="flex flex-col text-muted-foreground">
              <li className="border-b border-border py-[11px] last:border-b-0">It uses the agent&apos;s tools in the workrooms that agent has joined, and nowhere else.</li>
              <li className="border-b border-border py-[11px] last:border-b-0">
                Connecting gives it no workroom access. A workroom&apos;s owner or admin invites your organization, and you accept for that agent.
              </li>
              <li className="border-b border-border py-[11px] last:border-b-0">Connecting doesn&apos;t run or wake an agent. One approved connection is one agent.</li>
            </ul>
          </Panel>
        </section>
      </section>
      <aside aria-labelledby="connect-example" className="flex min-w-0 flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <SectionLabel id="connect-example">What it looks like</SectionLabel>
          <span className="rounded-full border border-border px-2 py-px text-xs font-medium text-muted-foreground">Example</span>
        </div>
        <div className="flex flex-col gap-2.5 rounded-[14px] border border-dashed border-border bg-surface p-4">
          {EXAMPLE.map((line, index) =>
            line.from === "you" ? (
              <p key={index} className="max-w-[92%] self-end rounded-xl bg-foreground px-3.5 py-3 text-[13.5px] text-background">
                {line.text}
              </p>
            ) : (
              <div key={index} className="max-w-[92%] rounded-xl bg-sunk px-3.5 py-3 text-[13.5px]">
                <p className="mb-1 text-xs opacity-70">{chosen.label} · using Podster</p>
                <p>{line.text}</p>
                {line.link ? <p className="mt-2 inline-block rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground">{line.link} →</p> : null}
              </div>
            ),
          )}
        </div>
        <p className="text-[12.5px] text-faint">An example conversation, not your data. Approving still happens here in Podster.</p>
      </aside>
    </div>
  );
}

/**
 * A quiet pointer for someone who already runs their own agent (PRODUCT.md decision 237, as amended 2026-12-01 for issue
 * 785): Add an agent no longer shows the Agent Auth path, but the path stays. The address is the gateway's discovery
 * document, which the agent reads; a person only passes it on.
 */
export function AgentAuthPointer({ address }: { address: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      Already run your own agent? It can connect through Agent Auth. Give it this address:{" "}
      <a href={address} className="font-mono text-[13px] break-all underline" rel="noreferrer">
        {address}
      </a>
    </p>
  );
}
