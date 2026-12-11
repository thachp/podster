"use client";

import { useId } from "react";
import { Button } from "@/components/design-system/button";
import { ReadFailure } from "@/components/shell/read-failure";
import { Input } from "@/components/ui/input";
import { visibleText } from "@/lib/public/visible-text";
import { ASKED, HostnameControls, type HostnameRole } from "../ship/custom-domain";
import { HOSTNAME_SETUP_WORDS } from "../ship/preview-model";
import { StateBadge } from "../settings/state-badge";
import { OFF_WHY } from "./model";
import { demoViewChips, describeDemoCheck, describeDemoHostname, explainDemoHostnameRefusal, ONLY_OWNER_HOSTNAME, ONLY_OWNER_REMOVE, type DemoHostnameRead } from "./hostname-model";

/** The Demo's custom hostname, in the demo's words: Connect and Remove, with DNS and TLS apart. */
const DEMO_ROLE: HostnameRole = {
  explain: explainDemoHostnameRefusal,
  describe: describeDemoHostname,
  check: describeDemoCheck,
  none: "None. It would be separate from the app's own custom domain and the preview's, and the same name can't be two of them.",
  field: "Custom Demo hostname",
  hint: "One hostname you control, such as demo.example.com. It can't be the app's or the preview's, or one of Podster's.",
  ask: {
    label: "Connect",
    title: "Connect this hostname to the Demo?",
    description: "Podster gives you a TXT record and a CNAME record to publish at your DNS provider. Nothing is held until Podster reads the TXT record, and the request ends after 72 hours. Once Cloudflare reports it active, it serves the current Demo, with the same access setting as the Demo's main address.",
    confirm: "Ask for the record",
    done: ASKED,
  },
  remove: {
    label: "Remove",
    title: "Remove the Demo's hostname?",
    description: "The Demo stops answering on this name first, then Podster removes it. The Demo's own address isn't touched. A claim never moves on: claiming it again, by anyone, needs a new record.",
    confirm: "Remove",
    done: "The Demo stops answering on that name. Podster is removing it.",
  },
  chips: true,
  opens: false,
  collapseRecords: false,
};

type View = { hostname: string; setup_status: keyof typeof HOSTNAME_SETUP_WORDS } | null | undefined;

/** The field and Connect, greyed, saying who can or why not, as the demo shows them to anyone who can't ask. */
function Greyed({ why }: { why: string }) {
  const field = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={field} className="sr-only">
        Custom Demo hostname
      </label>
      <Input id={field} className="min-w-[180px] flex-1 font-mono" disabled placeholder="demo.example.com" />
      <Button kind="plain" size="sm" disabled aria-disabled title={why}>
        Connect
      </Button>
    </div>
  );
}

/** A name that serves, as `getDemo` gives it to whoever may see the main host: its name and where its setup stands, with the demo's DNS and TLS chips worked out from that status alone. */
function Serving({ view, owner }: { view: NonNullable<View>; owner: boolean }) {
  const chips = demoViewChips(view.setup_status);
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <span className="min-w-[200px] flex-1">
        <span className="font-mono break-all">{visibleText(view.hostname)}</span>
        <br />
        <span className="text-[12.5px] text-faint">{view.setup_status === "active" ? "Serves the current Demo · HTTPS on" : HOSTNAME_SETUP_WORDS[view.setup_status]}</span>
      </span>
      {chips ? (
        <span className="flex flex-wrap items-center gap-2" aria-label="DNS and TLS">
          <StateBadge label={chips.dns === "proved" ? "DNS proved" : "DNS waiting"} meaning={chips.dns === "proved" ? "done" : "building"} />
          <StateBadge label={chips.tls === "active" ? "TLS active" : "TLS waiting"} meaning={chips.tls === "active" ? "done" : "building"} />
        </span>
      ) : null}
      {owner ? null : (
        <Button kind="ghost" size="sm" disabled aria-disabled title={ONLY_OWNER_REMOVE}>
          Remove
        </Button>
      )}
    </div>
  );
}

/**
 * The Design page's custom hostname (issue 979, slice G6; the demo's "Custom hostname"). The room's owner, whom
 * `getDemoHostname` answers (`read`), gets the whole request: its state, DNS and TLS, the records to publish, Check now,
 * Remove and a field to ask for a name. Asking and checking need Design on (`design_off`); removing only takes down, so it
 * works with Design off. Anyone else is shown only a name that serves (`view`, from `getDemo`), with its DNS and TLS chips
 * and the controls greyed, saying why: Design off first, as the demo's `hostWhy` does, else who can. Rust decides each command again.
 */
export function DemoHostname({ roomId, owner, read, view, off, writable, requestedByName = null }: { roomId: string; owner: boolean; read: DemoHostnameRead | null; view: View; off: boolean; writable: boolean; requestedByName?: string | null }) {
  if (owner && read?.kind === "read") {
    const request = read.request;
    const held = request !== null && (request.state === "pending" || request.state === "claimed" || request.state === "ending");
    return (
      <div className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-[18px] py-3">
        <HostnameControls role={DEMO_ROLE} base={`/api/v1/workspaces/${encodeURIComponent(roomId)}/demo-hostname`} request={request} controls={writable && !off} removable={writable} connectable requestedByName={requestedByName} />
        {/* Off, or archived: asking is refused, so the field is shown greyed, saying why. */}
        {!held && (off || !writable) ? <Greyed why={off ? OFF_WHY : "This workroom is archived."} /> : null}
      </div>
    );
  }
  // A refused read means Rust doesn't take this person for the owner (the page's view of the room was out of date), so
  // they're shown what anyone else is: the refusal's wording, never an invitation to refresh. Only a failed read is one.
  const asOwner = owner && read?.kind !== "refused";
  return (
    <div className="flex flex-col gap-3 rounded-[14px] border border-border bg-surface px-[18px] py-3">
      {asOwner && read?.kind === "failed" ? <ReadFailure /> : null}
      {view ? <Serving view={view} owner={asOwner} /> : <Greyed why={off ? OFF_WHY : asOwner ? "Refresh to read the Demo's hostname" : ONLY_OWNER_HOSTNAME} />}
    </div>
  );
}
