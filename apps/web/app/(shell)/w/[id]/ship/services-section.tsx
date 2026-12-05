"use client";

import { useId, useRef, useState, type RefObject } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReadFailure } from "@/components/shell/read-failure";
import { CommandNotice, useCommands, type Send } from "../team/commands";
import { ConfirmAction } from "../team/confirm-action";
import { FIELD, MOBILE_TARGET } from "../team/field";
import {
  type AppService,
  type AppServices,
  type AppServicesRead,
  appServicesOf,
  atLimit,
  bindingProblem,
  databaseWord,
  deletingCount,
  explainServiceRefusal,
  newerServices,
  SERVICES_EMPTY,
  SERVICES_FOOTNOTE,
  SERVICES_HIDDEN,
  SERVICES_MEMBER,
  SERVICES_OFF,
  STATE_WORDS,
} from "./services-model";

const dayOf = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const CONFLICT = "Someone changed the databases while you were working. Reload, then try again.";

/**
 * Ship · Infrastructure's databases (issue 892, slice 4; decision 279; apps/demo `infraTab()` within MANAGED-SERVICES.md
 * section 9's corrections): each managed D1 database by its binding name, whether it is connected, and where the live
 * site's and the previews' databases stand. Never a database's name, ID, tables or rows. The room's owner and admins, as
 * people (`manages`, the release configuration answering them), add, rename, disconnect, reconnect and delete them; people
 * in the room read them; the room answers everyone else nothing. In an archived room only Delete is offered, which only
 * takes away. `addedBy` names who added each, where the page knows their name. Rust decides every command again.
 */
export function ServicesSection({ roomId, read, manages, archived, addedBy }: { roomId: string; read: AppServicesRead; manages: boolean; archived: boolean; addedBy: Record<string, string> }) {
  if (read.kind === "off") return <p className="text-sm text-muted-foreground">{SERVICES_OFF}</p>;
  if (read.kind === "hidden") return <p className="text-sm text-muted-foreground">{SERVICES_HIDDEN}</p>;
  if (read.kind === "failed") return <ReadFailure />;
  // Keyed by the room, so one room's answered set never shows in another's.
  return <ServicesList key={roomId} roomId={roomId} services={read.services} manages={manages} archived={archived} addedBy={addedBy} />;
}

type Editing = { kind: "add" | "rename"; binding: string; value: string } | null;

function ServicesList({ roomId, services: read, manages, archived, addedBy }: { roomId: string; services: AppServices; manages: boolean; archived: boolean; addedBy: Record<string, string> }) {
  const commands = useCommands(null);
  const { send: sendNow, clear, retrying } = commands;
  // One change at a time (the review of PR 1018, item 2): every control is disabled from the moment one is sent until
  // its answer, and a second click while one is out sends nothing.
  const flying = useRef(false);
  const [inFlight, setInFlight] = useState(false);
  const send = (async (...args: Parameters<Send>) => {
    if (flying.current) return;
    flying.current = true;
    setInFlight(true);
    try {
      return await sendNow(...args);
    } finally {
      flying.current = false;
      setInFlight(false);
    }
  }) as Send;
  const busy = retrying || inFlight;
  const after = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [answered, setAnswered] = useState<AppServices | null>(null);
  const services = newerServices(read, answered);
  const took = (data: unknown) => {
    const next = appServicesOf(data);
    if (next) setAnswered((shown) => (shown !== null && shown.version >= next.version ? shown : next));
  };
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/app-services`;
  const at = (binding: string, action: string) => `${base}/${encodeURIComponent(binding)}/${action}`;
  const changes = manages && !archived;
  const names = services.services.map((s) => s.binding);
  const deleting = deletingCount(services);

  const add = (binding: string) =>
    send(base, { binding, kind: "d1", expected_version: services.version }, "Added. No database is made until a release or preview needs one. A release waiting for approval has to be asked for again.", {
      explain: explainServiceRefusal,
      conflict: CONFLICT,
      onOk: (data: unknown) => {
        took(data);
        setEditing(null);
      },
    });
  const rename = (from: string, binding: string) =>
    send(at(from, "rename"), { binding, expected_version: services.version }, "Renamed. The next release binds it under the new name. A release waiting for approval has to be asked for again.", {
      explain: explainServiceRefusal,
      conflict: CONFLICT,
      onOk: (data: unknown) => {
        took(data);
        setEditing(null);
      },
    });
  const disconnect = (binding: string) => send(at(binding, "disconnect"), { expected_version: services.version }, "Disconnected. The next release won't bind it. A release waiting for approval has to be asked for again.", { explain: explainServiceRefusal, conflict: CONFLICT, onOk: took });
  const reconnect = (binding: string) => send(at(binding, "reconnect"), { expected_version: services.version }, "Reconnected. The next release binds it again. A release waiting for approval has to be asked for again.", { explain: explainServiceRefusal, conflict: CONFLICT, onOk: took });

  return (
    <div className="flex flex-col gap-3">
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      {services.services.length === 0 ? (
        <p className="text-sm text-muted-foreground">{SERVICES_EMPTY}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-sm">
            <caption className="sr-only">Databases</caption>
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b border-border">
                <th scope="col" className="py-2 pr-3 font-medium">Binding</th>
                <th scope="col" className="py-2 pr-3 font-medium">State</th>
                <th scope="col" className="py-2 pr-3 font-medium">Live site</th>
                <th scope="col" className="py-2 pr-3 font-medium">Previews</th>
                <th scope="col" className="py-2 pr-3 font-medium">Added</th>
                {manages ? (
                  <th scope="col" className="py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {services.services.map((service) => (
                <tr key={service.id} className="align-top">
                  <td className="py-2.5 pr-3 font-mono text-[13px]">{service.binding}</td>
                  <td className={`py-2.5 pr-3 ${service.state === "connected" ? "" : "text-muted-foreground"}`}>{STATE_WORDS[service.state]}</td>
                  <td className="py-2.5 pr-3">{databaseWord(service.production)}</td>
                  <td className="py-2.5 pr-3">{databaseWord(service.preview)}</td>
                  <td className="py-2.5 pr-3 text-muted-foreground">{addedWords(service, addedBy)}</td>
                  {manages ? (
                    <td className="py-1.5">
                      <span className="flex flex-wrap justify-end gap-1.5">
                        {changes ? (
                          <>
                            <Button type="button" size="sm" variant="ghost" className={MOBILE_TARGET} disabled={busy} aria-label={`Rename ${service.binding}`} onClick={() => { clear(); setEditing({ kind: "rename", binding: service.binding, value: service.binding }); }}>
                              Rename
                            </Button>
                            {service.state === "connected" ? (
                              <ConfirmAction
                                label="Disconnect"
                                variant="ghost"
                                disabled={busy}
                                title={`Disconnect ${service.binding}?`}
                                description={`The next release won't bind it. Its databases and data are kept, still count toward the app's ${services.limit}, and you can reconnect it.`}
                                confirm="Disconnect"
                                action={() => disconnect(service.binding)}
                                focusAfter={after}
                              />
                            ) : (
                              <Button type="button" size="sm" variant="ghost" className={MOBILE_TARGET} disabled={busy} aria-label={`Reconnect ${service.binding}`} onClick={() => void reconnect(service.binding)}>
                                Reconnect
                              </Button>
                            )}
                          </>
                        ) : null}
                        <DeleteService base={base} service={service} version={services.version} send={send} onDeleted={took} disabled={busy} focusAfter={after} />
                      </span>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {deleting > 0 ? <p className="text-[13px] text-muted-foreground">{deleting === 1 ? "1 database of a deleted service is being deleted." : `${deleting} databases of deleted services are being deleted.`}</p> : null}
      {changes && editing ? (
        <BindingForm
          editing={editing}
          taken={names.filter((n) => n !== editing.binding)}
          disabled={busy}
          onChange={(value) => setEditing({ ...editing, value })}
          onSave={(value) => void (editing.kind === "add" ? add(value) : value === editing.binding ? setEditing(null) : rename(editing.binding, value))}
          onCancel={() => {
            clear();
            setEditing(null);
          }}
        />
      ) : null}
      {changes && !editing ? (
        <div>
          <Button type="button" size="sm" variant="outline" className={MOBILE_TARGET} disabled={busy || atLimit(services)} onClick={() => { clear(); setEditing({ kind: "add", binding: "", value: "" }); }}>
            Add a database
          </Button>
        </div>
      ) : null}
      <p className="text-[13px] text-muted-foreground">{manages ? SERVICES_FOOTNOTE : SERVICES_MEMBER}</p>
    </div>
  );
}

/** "Added by you, Dec 2", or by the person's name where the page knows it; never an ID. */
function addedWords(service: AppService, addedBy: Record<string, string>) {
  const who = Object.hasOwn(addedBy, service.added_by) ? addedBy[service.added_by] : null;
  return who ? `Added by ${who}, ${dayOf(service.added_at)}` : `Added ${dayOf(service.added_at)}`;
}

function BindingForm({ editing, taken, disabled, onChange, onSave, onCancel }: { editing: NonNullable<Editing>; taken: string[]; disabled: boolean; onChange: (value: string) => void; onSave: (value: string) => void; onCancel: () => void }) {
  const ids = { input: useId(), help: useId(), problem: useId() };
  const [touched, setTouched] = useState(false);
  const value = editing.value.trim();
  const problem = editing.kind === "rename" && value === editing.binding ? null : bindingProblem(value, taken);
  const adding = editing.kind === "add";
  return (
    // early-input: not needed, ServicesList renders it only after a click sets `editing`, which starts null.
    <form
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      aria-label={adding ? "Add a database" : `Rename ${editing.binding}`}
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (problem === null) onSave(value);
      }}
    >
      <label htmlFor={ids.input} className="text-[13.5px] font-semibold">
        {adding ? "Binding name" : "New binding name"}
      </label>
      <input
        id={ids.input}
        className={`${FIELD} max-w-[280px] font-mono uppercase`}
        value={editing.value}
        maxLength={64}
        autoComplete="off"
        spellCheck={false}
        placeholder={adding ? "ORDERS" : undefined}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value.toUpperCase())}
        onBlur={() => setTouched(true)}
        aria-invalid={touched && problem !== null}
        aria-describedby={`${adding ? `${ids.help} ` : ""}${ids.problem}`}
      />
      {adding ? (
        <span id={ids.help} className="text-[13px] text-muted-foreground">
          The app reads it as <span className="font-mono">env.NAME</span>. Capital letters, digits and underscores, starting with a letter.
        </span>
      ) : null}
      <p id={ids.problem} role="alert" className={touched && problem ? "text-[13px] text-foreground" : "sr-only"}>
        {touched && problem ? problem : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className={MOBILE_TARGET} disabled={disabled}>
          {adding ? "Add database" : "Rename"}
        </Button>
        <Button type="button" size="sm" variant="ghost" className={MOBILE_TARGET} disabled={disabled} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const explainDelete = (code: string, status: number) => explainServiceRefusal(code, status);

/**
 * Deleting a service and its databases' data (slice 3's `deleteAppService`), confirmed by typing its binding name, which
 * is sent as `confirm` exactly as stored. Stays open until the server answers. No promise about getting data back is made:
 * D1's undelete window isn't re-read (slice 3, decision 9).
 */
function DeleteService({ base, service, version, send, onDeleted, disabled, focusAfter }: { base: string; service: AppService; version: number; send: Send; onDeleted: (data: unknown) => void; disabled: boolean; focusAfter: RefObject<HTMLElement | null> }) {
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [acted, setActed] = useState(false);
  const matches = typed === service.binding;
  const confirm = async () => {
    if (!matches || pending) return;
    setPending(true);
    try {
      await send(`${base}/${encodeURIComponent(service.binding)}/delete`, { confirm: typed, expected_version: version }, "Deleted. Podster is deleting its databases. A release waiting for approval has to be asked for again.", { explain: explainDelete, conflict: CONFLICT, onOk: onDeleted });
    } finally {
      setPending(false);
      setActed(true);
      setOpen(false);
      setTyped("");
    }
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        if (!next) setTyped("");
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost" disabled={disabled} aria-label={`Delete ${service.binding}`} className={MOBILE_TARGET}>
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        onEscapeKeyDown={(event) => pending && event.preventDefault()}
        onCloseAutoFocus={(event) => {
          if (!acted) return;
          event.preventDefault();
          setActed(false);
          focusAfter.current?.focus();
        }}
      >
        {/* early-input: not needed, it's in an AlertDialog opened by a click, whose portal mounts only after hydration. */}
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Delete {service.binding} and its data?</AlertDialogTitle>
            <AlertDialogDescription className="break-words">Both its databases, the live site&apos;s and the previews&apos;, are deleted with everything in them. Podster can&apos;t bring them back.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <label htmlFor={inputId} className="text-[13.5px] font-semibold">
              Type <span className="font-mono font-medium">{service.binding}</span> to confirm
            </label>
            <Input id={inputId} value={typed} autoComplete="off" spellCheck={false} disabled={pending} onChange={(event) => setTyped(event.target.value)} className="max-w-[280px] font-mono" />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={!matches || pending}>
              {pending ? "Working…" : "Delete database"}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
