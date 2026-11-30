"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice, Panel } from "@/components/design-system/layout";
import { plainLine, plainName } from "@/components/agent-content/text";
import { clientCommand } from "@/lib/gateway/client";
import { ORG_COOKIE } from "@/lib/gateway/forward";
import { explainOrgRefusal } from "./model";

/** The owner's words for a deleted organization, exactly (decision 278, answer 4), as `podster_core::org_delete::ORG_DELETED_NOTICE` holds them. */
export const ORG_DELETED_NOTICE = "Your organization is deleted now, and nothing can act for it. Podster's operators can restore it for 7 days. After that its details are erased, though Cloudflare keeps a backup of its records for up to 30 more days.";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

export type DeleteOrganizationProps = {
  org: { id: string; name: string };
  /** The person's personal organization, where they land after; null if it isn't listed yet, when the gateway's default applies. */
  personalOrg: string | null;
  /** Everyone else in it, by name, who loses their place. */
  people: string[];
  /** Its agents, by name; null if that read failed. */
  agents: string[] | null;
  /** Names of its workrooms the viewer can see, by ID, to name the ones still blocking a delete. */
  roomNames: Record<string, string>;
};

const named = (name: string) => plainLine(name) || "Unnamed";

function listed(names: string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function explainDelete(code: string, status: number) {
  switch (code) {
    case "name_mismatch":
      return "That isn't the organization's name exactly, so nothing was deleted. Type it as it's shown.";
    case "organization_deleting":
      return "A delete of this organization is already under way. Refresh in a minute to see where it stands.";
    case "not_allowed":
      return "Only the person who created this organization, or its only admin, can delete it. Nothing was deleted.";
    case "upstream_unavailable":
      return "We can't tell whether this organization was deleted. Refresh before trying again.";
    default:
      return explainOrgRefusal(code, status);
  }
}

/** Sends the person to their own organization, since one naming the deleted organization is refused from now on. */
function workInPersonal(personalOrg: string | null) {
  const secure = location.protocol === "https:" ? "; secure" : "";
  document.cookie = personalOrg ? `${ORG_COOKIE}=${encodeURIComponent(personalOrg)}; path=/; max-age=${YEAR_SECONDS}; samesite=lax${secure}` : `${ORG_COOKIE}=; path=/; max-age=0; samesite=lax${secure}`;
}

/**
 * Deleting the organization (decision 278, after `apps/demo`'s "Delete organization" section): offered only to the person the
 * rule allows, its original creator or its only admin, as `/api/orgs` reports it, and the gateway and Rust decide the request.
 * The name as shown is typed to confirm, and the name as stored is sent as `confirm_name`. Nothing is optimistic: the dialog
 * stays until the server answers. Workrooms still here are named, from the refusal's IDs, and nothing is deleted; once it's
 * deleted the person works in Personal. The demo's "or moved to another organization" has nothing behind it, so it isn't said.
 */
export function DeleteOrganization({ org, personalOrg, people, agents, roomNames }: DeleteOrganizationProps) {
  const router = useRouter();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<string[] | null>(null);
  const shown = named(org.name);
  const matches = typed === plainName(org.name);

  const confirm = async () => {
    if (!matches || pending) return;
    setPending(true);
    setRefusal(null);
    try {
      const result = await clientCommand<{ status: string }>(`/api/orgs/${encodeURIComponent(org.id)}/delete`, { confirm_name: org.name });
      if (result.ok) {
        workInPersonal(personalOrg);
        setOpen(false);
        router.replace("/settings/organization?deleted=1");
        router.refresh();
        return;
      }
      if (result.code === "organization_has_workrooms") {
        setBlocking(result.workspaceIds ?? []);
        setOpen(false);
        setTyped("");
        return;
      }
      setRefusal(explainDelete(result.code, result.status));
    } catch {
      setRefusal(explainOrgRefusal("network"));
    } finally {
      setPending(false);
    }
  };

  const names = blocking?.map((id) => (roomNames[id] ? named(roomNames[id]) : null)).filter((name): name is string => name !== null) ?? [];
  const unseen = (blocking?.length ?? 0) - names.length;
  const goes = [
    people.length ? `Everyone's place in it: ${listed(people.map(named))}` : "Your place in it",
    agents === null ? "Its agents, disconnected everywhere, including other organizations' workrooms" : agents.length ? `Its agents, disconnected everywhere, including other organizations' workrooms: ${listed(agents.map(named))}` : null,
    "Its invitations, which stop working",
  ].filter((item): item is string => item !== null);

  return (
    <section aria-labelledby="org-delete" className="flex flex-col gap-2.5">
      <h2 id="org-delete" className="text-[13px] font-semibold">
        Delete organization
      </h2>
      <Panel className="flex flex-col gap-2.5 px-[18px] py-4">
        <p className="text-muted-foreground">Deleting it removes its people, agents and history. Its workrooms must be deleted first.</p>
        {blocking ? (
          <div role="status" className="flex flex-col gap-1.5 rounded-md border border-border p-3">
            <p className="font-semibold">
              {blocking.length === 1 ? "1 workroom is still here" : `${blocking.length} workrooms are still here`}
            </p>
            <p className="text-muted-foreground break-words">
              {names.length ? `Delete ${listed(names)}${unseen > 0 ? `, and ${unseen} you aren't in,` : ""} first.` : `Delete ${blocking.length === 1 ? "it" : "them"} first. You aren't in ${blocking.length === 1 ? "it" : "them"}, so ${blocking.length === 1 ? "its owner" : "their owners"} can.`} Then you can delete {shown}.
            </p>
            <Button type="button" size="sm" variant="ghost" className="self-start" onClick={() => setBlocking(null)}>
              OK
            </Button>
          </div>
        ) : (
          <AlertDialog
            open={open}
            onOpenChange={(next) => {
              if (pending) return;
              setOpen(next);
              if (!next) {
                setTyped("");
                setRefusal(null);
              }
            }}
          >
            <AlertDialogTrigger asChild>
              <Button type="button" size="sm" variant="destructive" className="self-start">
                Delete organization…
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent onEscapeKeyDown={(event) => pending && event.preventDefault()}>
              <form
                className="contents"
                onSubmit={(event) => {
                  event.preventDefault();
                  void confirm();
                }}
              >
                <AlertDialogHeader>
                  <AlertDialogTitle className="break-words">Delete “{shown}”?</AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="space-y-2 break-words">
                      <p>This deletes:</p>
                      <ul className="list-disc space-y-1 pl-5">
                        {goes.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                      <p>
                        <span className="font-semibold text-foreground">{ORG_DELETED_NOTICE}</span>
                      </p>
                      <p>A restore brings it back with only you in it, and its agents disconnected. Your own work stays in Personal.</p>
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="space-y-1.5">
                  <label htmlFor={inputId} className="text-[13.5px] font-semibold">
                    Type <span className="font-mono font-medium">{plainName(org.name)}</span> to confirm
                  </label>
                  <Input id={inputId} value={typed} autoComplete="off" spellCheck={false} disabled={pending} onChange={(event) => setTyped(event.target.value)} className="max-w-[360px]" />
                </div>
                {refusal ? (
                  <Notice tone="error" role="alert">
                    {refusal}
                  </Notice>
                ) : null}
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
                  <Button type="submit" variant="destructive" disabled={!matches || pending}>
                    {pending ? "Working…" : "Delete organization"}
                  </Button>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </Panel>
    </section>
  );
}
