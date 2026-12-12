"use client";

import { Check, ChevronDown, Copy } from "lucide-react";
import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { ReadFailure } from "@/components/shell/read-failure";
import { Button } from "@/components/ui/button";
import { visibleText } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../team/commands";
import { ConfirmAction } from "../team/confirm-action";
import { FIELD, MOBILE_TARGET } from "../team/field";
import { type AppHostname, checkable, CUSTOM_DOMAIN_UNAVAILABLE, dayOf, describeCheck, describeHostname, DNS_DELAY_NOTE, explainReleaseRefusal, holdsName, hostnameProblem, timeOf, type HostnameRead, type HostnameRequest } from "../settings/release-model";
import { StateBadge } from "../settings/state-badge";
import { describePreviewCheck, describePreviewHostname, dnsAndTls, explainPreviewHostnameRefusal, hostLink, HOSTNAME_SETUP_WORDS, OPENING_NEEDS_ACCESS, PREVIEW_HIDDEN, PREVIEW_UNAVAILABLE, PREVIEWS_OFF, type PreviewHostnameRead, type PreviewRead } from "./preview-model";

/** A day, and who, only where they can be named. */
const byWhom = (day: string, who: string | null) => (who ? `${day} by ${who}` : day);

const Row = ({ term, children, mono = false }: { term: string; children: React.ReactNode; mono?: boolean }) => (
  <>
    <dt className="text-muted-foreground">{term}</dt>
    <dd className={cn("min-w-0 break-all", mono && "font-mono")}>{children}</dd>
  </>
);

/** Which value was copied last, and how it went. One for all the records, so only the last copy says "Copied.". */
type Copied = { what: string; ok: boolean } | null;

/**
 * A value to publish at a DNS provider, in monospace, with a Copy button. The button copies exactly what the server
 * gave, which is what DNS needs; the text shown is the same value with nothing hidden in it. Copying changes nothing.
 */
function CopyText({ value, what, copied, setCopied }: { value: string; what: string; copied: Copied; setCopied: (copied: Copied) => void }) {
  const state = copied?.what !== what ? "idle" : copied.ok ? "copied" : "failed";
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied({ what, ok: true });
    } catch {
      setCopied({ what, ok: false });
    }
  }
  return (
    <span className="flex flex-col gap-1">
      <span className="flex min-w-0 items-start gap-2">
        <span className="min-w-0 flex-1 font-mono break-all">{visibleText(value)}</span>
        <Button type="button" variant="outline" size="sm" className={`${MOBILE_TARGET} shrink-0`} aria-label={`Copy ${what}`} onClick={() => void copy()}>
          {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />} Copy
        </Button>
      </span>
      <span role="status" className="text-xs text-muted-foreground">
        {state === "copied" ? "Copied." : state === "failed" ? "Couldn't copy. Select it and copy it yourself." : ""}
      </span>
    </span>
  );
}

/**
 * The two records a room's owner publishes for a custom domain, as the demo's Domains panel lists a record: its type,
 * its name and its value, each to copy. The TXT record proves control and is checked every day; the CNAME points the
 * name at the content domain's fallback origin, the target the server names from its own configuration, never this
 * page's.
 */
/**
 * Once a name is claimed, its records stay to keep, not to add: the TXT record is read again every day. The Demo's card says
 * so here, since it has no state text of its own in the demo; the app's and the preview's say it in their state text. While
 * TLS waits the name doesn't serve yet, so it "won't start serving" without them, as demo PR 1138 words it.
 */
const keepRecords = (request: HostnameRequest) => `Keep these records published. Podster checks the TXT record again every day, and the name ${request.setup_status === "active" ? "stops serving" : "won't start serving"} if it's gone.`;

function DnsRecords({ request, keep = false }: { request: HostnameRequest; keep?: boolean }) {
  const [copied, setCopied] = useState<Copied>(null);
  const shared = { copied, setCopied };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {keep && request.state === "claimed" ? keepRecords(request) : <>At the company that runs DNS for {visibleText(request.hostname)}, add these two records:</>}
      </p>
      <div className="divide-y rounded-md border">
        <section aria-label="TXT record" className="space-y-2 p-3">
          <p className="text-sm font-medium">1. Prove you control the name</p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <Row term="Type">TXT</Row>
            <Row term="Name">
              <CopyText value={request.challenge_name} what="TXT record name" {...shared} />
            </Row>
            <Row term="Value">
              <CopyText value={request.challenge_value} what="TXT record value" {...shared} />
            </Row>
          </dl>
        </section>
        <section aria-label="CNAME record" className="space-y-2 p-3">
          <p className="text-sm font-medium">2. Point the name at Podster</p>
          {request.cname_target ? (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
              <Row term="Type">CNAME</Row>
              <Row term="Name">
                <CopyText value={request.hostname} what="CNAME record name" {...shared} />
              </Row>
              <Row term="Points to">
                <CopyText value={request.cname_target} what="CNAME record target" {...shared} />
              </Row>
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">Podster can&apos;t name this record yet: this deployment has no app domain set up.</p>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * The records behind a Show/Hide control (issue 786), closed until asked for, so the hostname and its status stay what the
 * section shows first. The button says whether the records are shown (`aria-expanded`) and names the region it opens; the
 * closed region stays in the page, hidden, so its copy state and values are the same when it opens again.
 */
function DnsDisclosure({ request, open, setOpen }: { request: HostnameRequest; open: boolean; setOpen: (open: boolean) => void }) {
  const panel = useId();
  return (
    <div className="space-y-3">
      <Button type="button" variant="outline" size="sm" className={MOBILE_TARGET} aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        {open ? "Hide DNS records" : "Show DNS records"}
        <ChevronDown aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-180")} />
      </Button>
      <div id={panel} hidden={!open}>
        <DnsRecords request={request} />
      </div>
    </div>
  );
}

/**
 * Ship's Settings (DEMO-TO-WEB.md slice 7): the app's custom domain, moved here from Workroom Settings, and the preview's
 * custom hostname. Each shows what its read said, and its controls only for the owner and admins, as people, by the release
 * configuration answering them (`controls`). Rust decides every command again.
 */
/** `removable` defaults to `controls`; with Ship off (issue 891, ruling 36) removing stays allowed while asking and checking aren't. */
export function AppDomain({ roomId, hostname, controls, removable = controls, requestedByName }: { roomId: string; hostname: HostnameRead | null; controls: boolean; removable?: boolean; requestedByName: string | null }) {
  if (hostname === null) return <p className="text-sm text-muted-foreground">Only this workroom&apos;s owner and admins see its custom domain, and only where release is available on this Podster deployment.</p>;
  if (hostname === "failed") return <ReadFailure />;
  if (hostname === "unavailable")
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StateBadge label="Not available yet" meaning="neutral" />
        <span className="text-sm text-muted-foreground">{CUSTOM_DOMAIN_UNAVAILABLE}</span>
      </div>
    );
  return <CustomDomain roomId={roomId} request={hostname.request} controls={controls} removable={removable} requestedByName={requestedByName} />;
}

export function CustomDomain({ roomId, request, controls, removable = controls, requestedByName }: { roomId: string; request: HostnameRequest | null; controls: boolean; removable?: boolean; requestedByName: string | null }) {
  return <HostnameControls role={APP_ROLE} base={`/api/v1/workspaces/${encodeURIComponent(roomId)}/app-hostname`} request={request} controls={controls} removable={removable} connectable requestedByName={requestedByName} />;
}

/** What a hostname's role says and asks: production's custom domain, the preview's or the Demo's custom hostname. */
export type HostnameRole = {
  explain: (code: string, status?: number) => string;
  describe: typeof describeHostname;
  check: typeof describeCheck;
  none: string;
  field: string;
  hint: string;
  ask: { label: string; title: string; description: string; confirm: string; done: string };
  /** Removing a claimed name: its title, description and what it says once done may depend on where the name's setup stands. */
  remove: { label: string; title: Said; description: Said; confirm: string; done: Said };
  /** Whether dropping a pending request asks first. The Demo's doesn't, as the demo's card drops it at once: nothing is held yet. */
  confirmDrop: boolean;
  /** The demo's DNS and TLS chips, apart: the preview's and the Demo's. */
  chips: boolean;
  /** Whether TLS's chip waits until DNS is proved, as the demo's Demo card shows a pending request with "DNS waiting" alone. */
  tlsAfterDns: boolean;
  /** Whether the records' intro says to keep them once claimed (the Demo's, whose state text leaves it out). */
  keepRecords: boolean;
  /** A short line under the state, where the demo's card shows one: the Demo's. */
  line: ((request: HostnameRequest) => string | null) | null;
  /** A link to open the name once Cloudflare reads it active: the preview's only. */
  opens: boolean;
  /** Whether the records to publish sit behind Show DNS records, closed at first (issue 786): the app's custom domain's only. */
  collapseRecords: boolean;
};

/** Words that may depend on the request they're about. */
export type Said = string | ((request: HostnameRequest) => string);
const say = (said: Said, request: HostnameRequest) => (typeof said === "string" ? said : said(request));

export const ASKED = "Asked for the name. Publish the two records shown here; nothing is held until Podster reads the TXT record.";

const APP_ROLE: HostnameRole = {
  explain: explainReleaseRefusal,
  describe: describeHostname,
  check: describeCheck,
  none: "This workroom has no custom domain. It can have one, once you prove you control it.",
  field: "Hostname",
  hint: "One hostname you control, such as app.example.com. Podster's own domains can't be used.",
  ask: {
    label: "Ask for this domain",
    title: "Ask to use this hostname?",
    description: "Podster gives you a TXT record and a CNAME record to publish at your DNS provider. Nothing is held until Podster reads the TXT record, and the request ends after 72 hours. This maps no address by itself: the app is served there only while release is on and a release is served.",
    confirm: "Ask for the record",
    done: ASKED,
  },
  remove: {
    label: "Remove this domain",
    title: "Remove this custom domain?",
    description: "The app stops being served on this name first, then Podster removes it. A claim never moves on: claiming it again, by anyone, needs a new record.",
    confirm: "Remove the domain",
    done: "This workroom has stopped using the name. Podster is removing it.",
  },
  confirmDrop: true,
  chips: false,
  tlsAfterDns: false,
  keepRecords: false,
  line: null,
  opens: false,
  collapseRecords: true,
};

/** The preview's custom hostname (M8 step 10), in the demo's words: Connect and Disconnect, with DNS and TLS apart. */
const PREVIEW_ROLE: HostnameRole = {
  explain: explainPreviewHostnameRefusal,
  describe: describePreviewHostname,
  check: describePreviewCheck,
  none: "None. It would be separate from the app's own custom domain, and the same name can't be both.",
  field: "Custom preview hostname",
  hint: "One hostname you control, such as preview.example.com. It can't be the app's own domain, or one of Podster's.",
  ask: {
    label: "Connect",
    title: "Connect this hostname to the preview?",
    description: "Podster gives you a TXT record and a CNAME record to publish at your DNS provider. Nothing is held until Podster reads the TXT record, and the request ends after 72 hours. Once Cloudflare reports it active, the preview answers there too, and opening it still needs access to this room.",
    confirm: "Ask for the record",
    done: ASKED,
  },
  remove: {
    label: "Disconnect",
    title: "Disconnect this preview hostname?",
    description: "The preview stops answering on this name first, then Podster removes it. The app's own custom domain isn't touched. A claim never moves on: claiming it again, by anyone, needs a new record.",
    confirm: "Disconnect",
    done: "The preview stops answering on that name. Podster is removing it.",
  },
  confirmDrop: true,
  chips: true,
  tlsAfterDns: false,
  keepRecords: false,
  line: null,
  opens: true,
  collapseRecords: false,
};

/**
 * The preview's custom hostname. Its owner and admins, whom `getPreviewHostname` answers (`hostname`), get the whole request
 * with Connect, Check now and Disconnect; anyone else, or anyone that read refused, gets the name and setup status only, as
 * `getPreview` gives every viewer. `controls` is whether to offer asking and checking, `removable` disconnecting, which an
 * archived room still allows. Rust decides each command again, and a private room's access stays the API's.
 */
export function PreviewHostname({ roomId, read, hostname = null, controls = false, removable = false, requestedByName = null }: { roomId: string; read: PreviewRead; hostname?: PreviewHostnameRead | null; controls?: boolean; removable?: boolean; requestedByName?: string | null }) {
  if (read.kind === "failed") return <ReadFailure />;
  if (read.kind === "unavailable" || read.kind === "off" || read.kind === "hidden") return <p className="text-sm text-muted-foreground">{read.kind === "unavailable" ? PREVIEW_UNAVAILABLE : read.kind === "off" ? PREVIEWS_OFF : PREVIEW_HIDDEN}</p>;
  const hasPreview = read.preview !== null && read.preview.state === "active";
  if (hostname?.kind === "read") {
    if (!hasPreview && hostname.request === null) return <p className="text-sm text-muted-foreground">This workroom has no preview, so it has no preview hostname. Make a preview first, then connect one.</p>;
    return <HostnameControls role={PREVIEW_ROLE} base={`/api/v1/workspaces/${encodeURIComponent(roomId)}/preview-hostname`} request={hostname.request} controls={controls} removable={removable} connectable={hasPreview} requestedByName={requestedByName} />;
  }
  if (hostname?.kind === "failed")
    return (
      <div className="space-y-2">
        <ReadFailure />
        <PreviewHostnameView read={read} />
      </div>
    );
  return <PreviewHostnameView read={read} />;
}

/** The preview's custom hostname, only as `getPreview` gives it: linked once active, and only if it's a plain DNS name. */
function PreviewHostnameView({ read }: { read: Extract<PreviewRead, { kind: "read" }> }) {
  if (read.preview === null || read.preview.state !== "active") return <p className="text-sm text-muted-foreground">This workroom has no preview, so it has no preview hostname.</p>;
  const custom = read.preview.custom_host;
  const link = custom?.setup_status === "active" ? hostLink(custom.hostname) : null;
  if (!custom) return <p className="text-sm text-muted-foreground">{PREVIEW_ROLE.none}</p>;
  return (
    <p className="text-sm">
      {link ? (
        <a href={link} target="_blank" rel="noopener noreferrer" className="font-mono break-all text-primary underline">
          {visibleText(custom.hostname)}
        </a>
      ) : (
        <code className="font-mono break-all">{visibleText(custom.hostname)}</code>
      )}{" "}
      · {HOSTNAME_SETUP_WORDS[custom.setup_status]}
    </p>
  );
}

/** DNS proof and TLS, apart, as the demo shows a preview hostname's, and the Demo's with TLS only once DNS is proved. */
function DnsTlsChips({ request, tlsAfterDns }: { request: HostnameRequest; tlsAfterDns: boolean }) {
  const chips = dnsAndTls(request);
  if (!chips) return null;
  return (
    <div role="group" className="flex flex-wrap items-center gap-2" aria-label="DNS and TLS">
      <StateBadge label={chips.dns === "proved" ? "DNS proved" : "DNS waiting"} meaning={chips.dns === "proved" ? "done" : "building"} />
      {tlsAfterDns && chips.dns === "waiting" ? null : <StateBadge label={chips.tls === "active" ? "TLS active" : "TLS waiting"} meaning={chips.tls === "active" ? "done" : "building"} />}
    </div>
  );
}

/**
 * A room's custom hostname of one role, as its read answered the room's owner or an admin: its state, the records to
 * publish, Check now, removal and a field to ask for a name. `connectable` is false where asking would be refused for a
 * reason the page already read (no preview), so no field is offered; the API decides again either way.
 */
/** `greyedWhy`, where asking and checking are refused for a reason the page already read, shows Check now greyed with it instead of hiding it. */
export function HostnameControls({ role, base, request, controls, removable, connectable, requestedByName, greyedWhy = null }: { role: HostnameRole; base: string; request: HostnameRequest | null; controls: boolean; removable: boolean; connectable: boolean; requestedByName: string | null; greyedWhy?: string | null }) {
  const commands = useCommands(null);
  const { send, clear, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const ids = { name: useId(), problem: useId() };
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  // What the last "Check now" found, shown beside the button until another command is sent.
  const [found, setFound] = useState<ReturnType<typeof describeCheck> | null>(null);
  const [checking, setChecking] = useState(false);
  // A drop sent without asking first (`confirmDrop` off), in flight, so it can't be sent twice.
  const [dropping, setDropping] = useState(false);
  // The records start closed, and open by themselves once a name was just asked for, since that answer says to publish them.
  const [recordsOpen, setRecordsOpen] = useState(false);
  const problem = hostnameProblem(name);
  const held = holdsName(request);
  const shown = request ? role.describe(request) : null;
  const open = role.opens && request?.state === "claimed" && request.setup_status === "active" ? hostLink(request.hostname) : null;

  const ask = () =>
    send(base, { hostname: name.trim() }, role.ask.done, {
      method: "PUT",
      explain: role.explain,
      onOk: () => {
        setName("");
        setRecordsOpen(true);
      },
    });
  const checkNow = async () => {
    clear();
    setFound(null);
    setChecking(true);
    const before = request?.setup_status;
    await send<AppHostname>(`${base}/check`, {}, () => null, { explain: role.explain, onOk: (data) => setFound(role.check(data.request, before)) });
    setChecking(false);
  };
  const remove = () => send(base, {}, !request || request.state === "pending" ? "The request is dropped." : say(role.remove.done, request), { method: "DELETE", explain: role.explain });
  const line = request && role.line ? role.line(request) : null;
  const drop = async () => {
    setDropping(true);
    await remove();
    setDropping(false);
    after.current?.focus();
  };

  return (
    <div className="space-y-3">
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      {!request ? <p className="text-sm">{role.none}</p> : null}
      {request && shown ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <StateBadge label={shown.label} meaning={shown.meaning} />
            <span className="text-sm">{shown.text}</span>
          </div>
          {line ? <p className="text-sm text-muted-foreground">{line}</p> : null}
          {role.chips ? <DnsTlsChips request={request} tlsAfterDns={role.tlsAfterDns} /> : null}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <Row term="Hostname" mono>
              {visibleText(request.hostname)}
            </Row>
            {request.state === "pending" ? <Row term="Ends">{`${new Date(request.expires_at).toISOString().slice(0, 16).replace("T", " ")} UTC, if the TXT record isn't read by then`}</Row> : null}
            {checkable(request) ? <Row term="Last checked">{request.checked_at === null ? "Not yet" : timeOf(request.checked_at)}</Row> : null}
            {checkable(request) && request.next_check_at !== null ? <Row term="Next check">{timeOf(request.next_check_at)}</Row> : null}
            <Row term="Asked on">{byWhom(dayOf(request.requested_at), requestedByName)}</Row>
          </dl>
          {open ? (
            <p className="flex flex-col gap-1 text-sm">
              <a href={open} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                Open the preview
              </a>
              <span className="text-muted-foreground">{OPENING_NEEDS_ACCESS}</span>
            </p>
          ) : null}
          {request.state === "pending" || request.state === "claimed" ? role.collapseRecords ? <DnsDisclosure request={request} open={recordsOpen} setOpen={setRecordsOpen} /> : <DnsRecords request={request} keep={role.keepRecords} /> : null}
        </>
      ) : null}

      {controls && checkable(request) ? (
        <Button type="button" variant="outline" size="sm" className={MOBILE_TARGET} disabled={retrying || checking} onClick={() => void checkNow()}>
          {checking ? "Checking…" : "Check now"}
        </Button>
      ) : greyedWhy && checkable(request) ? (
        <Button type="button" variant="outline" size="sm" className={MOBILE_TARGET} disabled aria-disabled title={greyedWhy}>
          Check now
        </Button>
      ) : null}
      {/* What the last check found stays when the answer moves the request on, and the button goes. */}
      <div role="status" className="space-y-1 text-sm empty:hidden">
        {found ? <p>{found.text}</p> : null}
        {found?.notFound ? <p className="text-muted-foreground">{DNS_DELAY_NOTE}</p> : null}
      </div>

      {removable && request && request.state === "pending" && !role.confirmDrop ? (
        <Button type="button" variant="outline" size="sm" className={MOBILE_TARGET} disabled={retrying || dropping} onClick={() => void drop()}>
          {role.remove.label}
        </Button>
      ) : removable && request && (request.state === "pending" || request.state === "claimed") ? (
        <ConfirmAction
          label={request.state === "pending" ? "Drop this request" : role.remove.label}
          variant="outline"
          destructive={request.state === "claimed"}
          disabled={retrying}
          title={request.state === "pending" ? "Drop this hostname request?" : say(role.remove.title, request)}
          description={request.state === "pending" ? "The record stops counting. Asking again gives a new record." : say(role.remove.description, request)}
          confirm={request.state === "pending" ? "Drop the request" : role.remove.confirm}
          action={remove}
          focusAfter={after}
        />
      ) : null}

      {controls && connectable && !held ? (
        <div className="space-y-2">
          <div className="space-y-1">
            <label htmlFor={ids.name} className="text-sm font-medium">
              {role.field}
            </label>
            <input
              id={ids.name}
              className={`${FIELD} max-w-sm font-mono`}
              value={name}
              maxLength={253}
              autoComplete="off"
              spellCheck={false}
              inputMode="url"
              aria-invalid={touched && problem !== null}
              aria-describedby={ids.problem}
              disabled={retrying}
              onChange={(event) => {
                clear();
                setFound(null);
                setName(event.target.value);
              }}
              onBlur={() => setTouched(true)}
            />
            <p id={ids.problem} aria-live="polite" className={cn("text-sm", touched && problem ? "text-foreground" : "text-muted-foreground")}>
              {touched && problem ? problem : role.hint}
            </p>
          </div>
          <ConfirmAction label={role.ask.label} disabled={retrying || problem !== null} title={role.ask.title} description={role.ask.description} confirm={role.ask.confirm} action={ask} focusAfter={after} />
        </div>
      ) : null}
    </div>
  );
}
