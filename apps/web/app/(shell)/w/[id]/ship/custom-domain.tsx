"use client";

import { Check, Copy } from "lucide-react";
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
import { hostLink, HOSTNAME_SETUP_WORDS, PREVIEW_HIDDEN, PREVIEW_HOSTNAME_PENDING, PREVIEW_UNAVAILABLE, PREVIEWS_OFF, type PreviewRead } from "./preview-model";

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
function DnsRecords({ request }: { request: HostnameRequest }) {
  const [copied, setCopied] = useState<Copied>(null);
  const shared = { copied, setCopied };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">At the company that runs DNS for {visibleText(request.hostname)}, add these two records:</p>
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
 * Ship's Settings (DEMO-TO-WEB.md slice 7): the app's custom domain, moved here from Workroom Settings, and the preview's
 * custom hostname. Each shows what its read said, and its controls only for the owner and admins, as people, by the release
 * configuration answering them (`controls`). Rust decides every command again.
 */
export function AppDomain({ roomId, hostname, controls, requestedByName }: { roomId: string; hostname: HostnameRead | null; controls: boolean; requestedByName: string | null }) {
  if (hostname === null) return <p className="text-sm text-muted-foreground">Only this workroom&apos;s owner and admins see its custom domain, and only where release is available on this Podster deployment.</p>;
  if (hostname === "failed") return <ReadFailure />;
  if (hostname === "unavailable")
    return (
      <div className="flex flex-wrap items-center gap-2">
        <StateBadge label="Not available yet" meaning="neutral" />
        <span className="text-sm text-muted-foreground">{CUSTOM_DOMAIN_UNAVAILABLE}</span>
      </div>
    );
  return <CustomDomain roomId={roomId} request={hostname.request} controls={controls} requestedByName={requestedByName} />;
}

/** The preview's custom hostname, only as `getPreview` gives it: linked once active, and only if it's a plain DNS name. */
export function PreviewHostname({ read, manages }: { read: PreviewRead; manages: boolean }) {
  if (read.kind === "failed") return <ReadFailure />;
  if (read.kind === "unavailable" || read.kind === "off" || read.kind === "hidden") return <p className="text-sm text-muted-foreground">{read.kind === "unavailable" ? PREVIEW_UNAVAILABLE : read.kind === "off" ? PREVIEWS_OFF : PREVIEW_HIDDEN}</p>;
  if (read.preview === null || read.preview.state !== "active") return <p className="text-sm text-muted-foreground">This workroom has no preview, so it has no preview hostname.</p>;
  const custom = read.preview.custom_host;
  const link = custom?.setup_status === "active" ? hostLink(custom.hostname) : null;
  return (
    <div className="space-y-1">
      {custom ? (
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
      ) : (
        <p className="text-sm text-muted-foreground">None. It would be separate from the app&apos;s own custom domain, and the same name can&apos;t be both.</p>
      )}
      {/* M8 step 10: Connect, Check now and Disconnect go here, on getPreviewHostname and its commands, once they're built. */}
      {manages ? <p className="text-sm text-muted-foreground">{PREVIEW_HOSTNAME_PENDING}</p> : null}
    </div>
  );
}

export function CustomDomain({ roomId, request, controls, requestedByName }: { roomId: string; request: HostnameRequest | null; controls: boolean; requestedByName: string | null }) {
  const commands = useCommands(null);
  const { send, clear, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const ids = { name: useId(), problem: useId() };
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  // What the last "Check now" found, shown beside the button until another command is sent.
  const [found, setFound] = useState<ReturnType<typeof describeCheck> | null>(null);
  const [checking, setChecking] = useState(false);
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/app-hostname`;
  const problem = hostnameProblem(name);
  const held = holdsName(request);
  const shown = request ? describeHostname(request) : null;

  const ask = () => send(base, { hostname: name.trim() }, "Asked for the name. Publish the two records shown here; nothing is held until Podster reads the TXT record.", { method: "PUT", explain: explainReleaseRefusal, onOk: () => setName("") });
  const checkNow = async () => {
    clear();
    setFound(null);
    setChecking(true);
    const before = request?.setup_status;
    await send<AppHostname>(`${base}/check`, {}, () => null, { explain: explainReleaseRefusal, onOk: (data) => setFound(describeCheck(data.request, before)) });
    setChecking(false);
  };
  const remove = () => send(base, {}, request?.state === "pending" ? "The request is dropped." : "This workroom has stopped using the name. Podster is removing it.", { method: "DELETE", explain: explainReleaseRefusal });

  return (
    <div className="space-y-3">
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      {!request ? <p className="text-sm">This workroom has no custom domain. It can have one, once you prove you control it.</p> : null}
      {request && shown ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <StateBadge label={shown.label} meaning={shown.meaning} />
            <span className="text-sm">{shown.text}</span>
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <Row term="Hostname" mono>
              {visibleText(request.hostname)}
            </Row>
            {request.state === "pending" ? <Row term="Ends">{`${new Date(request.expires_at).toISOString().slice(0, 16).replace("T", " ")} UTC, if the TXT record isn't read by then`}</Row> : null}
            {checkable(request) ? <Row term="Last checked">{request.checked_at === null ? "Not yet" : timeOf(request.checked_at)}</Row> : null}
            {checkable(request) && request.next_check_at !== null ? <Row term="Next check">{timeOf(request.next_check_at)}</Row> : null}
            <Row term="Asked on">{byWhom(dayOf(request.requested_at), requestedByName)}</Row>
          </dl>
          {request.state === "pending" || request.state === "claimed" ? <DnsRecords request={request} /> : null}
        </>
      ) : null}

      {controls && checkable(request) ? (
        <Button type="button" variant="outline" size="sm" className={MOBILE_TARGET} disabled={retrying || checking} onClick={() => void checkNow()}>
          {checking ? "Checking…" : "Check now"}
        </Button>
      ) : null}
      {/* What the last check found stays when the answer moves the request on, and the button goes. */}
      <div role="status" className="space-y-1 text-sm empty:hidden">
        {found ? <p>{found.text}</p> : null}
        {found?.notFound ? <p className="text-muted-foreground">{DNS_DELAY_NOTE}</p> : null}
      </div>

      {controls && request && (request.state === "pending" || request.state === "claimed") ? (
        <ConfirmAction
          label={request.state === "pending" ? "Drop this request" : "Remove this domain"}
          variant="outline"
          destructive={request.state === "claimed"}
          disabled={retrying}
          title={request.state === "pending" ? "Drop this hostname request?" : "Remove this custom domain?"}
          description={
            request.state === "pending"
              ? "The record stops counting. Asking again gives a new record."
              : "The app stops being served on this name first, then Podster removes it. A claim never moves on: claiming it again, by anyone, needs a new record."
          }
          confirm={request.state === "pending" ? "Drop the request" : "Remove the domain"}
          action={remove}
          focusAfter={after}
        />
      ) : null}

      {controls && !held ? (
        <div className="space-y-2">
          <div className="space-y-1">
            <label htmlFor={ids.name} className="text-sm font-medium">
              Hostname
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
              {touched && problem ? problem : "One hostname you control, such as app.example.com. Podster's own domains can't be used."}
            </p>
          </div>
          <ConfirmAction
            label="Ask for this domain"
            disabled={retrying || problem !== null}
            title="Ask to use this hostname?"
            description="Podster gives you a TXT record and a CNAME record to publish at your DNS provider. Nothing is held until Podster reads the TXT record, and the request ends after 72 hours. This maps no address by itself: the app is served there only while release is on and a release is served."
            confirm="Ask for the record"
            action={ask}
            focusAfter={after}
          />
        </div>
      ) : null}
    </div>
  );
}
