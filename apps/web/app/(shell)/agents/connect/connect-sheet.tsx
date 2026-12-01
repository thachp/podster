"use client";

import { cn } from "cn";
import type { RunnerProvider } from "@/app/(focused)/pairing/model";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { SHEET_WIDTHS } from "@/components/sheet/target-sheet";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { RunnerPairing } from "./runner-pairing";

/**
 * The Add an agent Sheet (issue 785): one compact picker of the agents Runner may run, then the existing Runner pairing
 * steps. Connecting a chat app over MCP is its own flow under Account, not here.
 */
export function ConnectSheet({ gatewayUrl, canConnect, providers = ["claude"] }: { gatewayUrl: string; canConnect: boolean; providers?: RunnerProvider[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(true);
  const titleRef = useRef<HTMLHeadingElement>(null);

  function close() {
    setOpen(false);
    router.push("/agents", { scroll: false });
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && close()}>
      <SheetContent
        side="right"
        className={cn("w-full overflow-y-auto", SHEET_WIDTHS.default)}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (document.querySelector<HTMLElement>("[data-connect-launcher]") ?? document.getElementById("main-content"))?.focus();
        }}
      >
        <SheetHeader>
          <SheetTitle ref={titleRef} tabIndex={-1} className="pr-8 outline-none">
            Add an agent
          </SheetTitle>
          <SheetDescription>Pair Podster Runner on your machine. Your model key never leaves it, and Podster never runs your agent.</SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-4 px-4 pb-4">
          {!canConnect ? <p>Only an organization&apos;s admins can add an agent. Ask one of yours to add it.</p> : <RunnerPairing gateway={gatewayUrl} providers={providers} />}
        </div>
        <SheetFooter>
          <p className="text-sm text-muted-foreground">Adding an agent gives it no workroom access. That&apos;s set separately.</p>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
