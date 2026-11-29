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

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3.5 border-b border-border px-4 py-4 last:border-b-0">
      <span aria-hidden className="grid size-6 flex-none place-items-center rounded-full bg-sunk text-xs font-semibold text-muted-foreground">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <h2 className="font-semibold">{title}</h2>
        {children}
      </div>
    </li>
  );
}

/**
 * The person's own chat assistant over MCP. Only the gateway's public address is shown: the assistant gets its access by
 * sending the person to Podster's consent page, so nothing here holds or shows a token.
 */
export function ConnectChat({ mcpAddress, canApprove }: { mcpAddress: string; canApprove: boolean }) {
  const [assistant, setAssistant] = useState<Assistant>("claude");
  const chosen = ASSISTANTS.find((item) => item.value === assistant) ?? ASSISTANTS[0];
  return (
    <div className="grid max-w-[720px] gap-6">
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
      <section aria-labelledby="connect-what" className="space-y-2.5">
        <h2 id="connect-what" className="text-xs font-medium tracking-wide text-faint uppercase">
          What it can do
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>It uses the agent&apos;s tools in the workrooms that agent has joined, and nowhere else.</li>
          <li>Connecting gives it no workroom access. A workroom&apos;s owner or admin invites your organization, and you accept for that agent.</li>
          <li>Connecting doesn&apos;t run or wake an agent. One approved connection is one agent.</li>
        </ul>
        <p className="text-sm text-faint">
          It appears under{" "}
          <Link href="/agents" prefetch={false} className="underline">
            Your agents
          </Link>{" "}
          once approved, where your organization&apos;s admins can disconnect it.
        </p>
      </section>
    </div>
  );
}
