"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Notice, Panel, Row } from "@/components/design-system/layout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useEarlyInput } from "@/hooks/use-early-input";
import { clientCommand } from "@/lib/gateway/client";

/** The gateway's own limit is in bytes; this only stops an obviously long name before it's sent. */
const MAX_NAME = 80;

type Created = { id: string; name: string };

/**
 * Create an organization: the name only (decision 260 keeps its web address, website and logo for later). It shows the
 * server's answer, never a guess, and the gateway decides who becomes its first admin.
 */
export function CreateOrganization() {
  const early = useEarlyInput();
  const router = useRouter();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    if (created) heading.current?.focus();
  }, [created]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setProblem("Give the organization a name.");
    setSaving(true);
    setProblem(null);
    const result = await clientCommand<Created>("/api/orgs", { name: trimmed }).catch(() => null);
    setSaving(false);
    if (result?.ok) {
      setName("");
      setCreated(result.data);
      // The account menu and Your workrooms list organizations, so they read the new one.
      router.refresh();
    } else if (result?.status === 400) setProblem("That name isn't allowed. Try a shorter one. Nothing was created.");
    else if (result?.status === 429) setProblem("Too many requests. Wait a minute and try again. Nothing was created.");
    else if (result && result.status < 500) setProblem("That wasn't created. You may no longer be allowed to do this.");
    // A lost answer or a server error can come after the organization was made.
    else setProblem("We can't tell whether it was created. Check your account menu before trying again.");
  }

  if (created) {
    const shown = plainLine(created.name) || "Your organization";
    return (
      <div className="flex max-w-[640px] flex-col gap-4">
        <div role="status">
          <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold break-words outline-none">
            {shown} is ready
          </h2>
          <p className="text-muted-foreground">You&apos;re its first admin. It has no people, agents or workrooms yet.</p>
        </div>
        <Panel>
          <Row>
            <span className="min-w-0 flex-1">
              <Link href={`/settings/organization?org=${encodeURIComponent(created.id)}`} prefetch={false} className="font-semibold underline-offset-4 hover:underline">
                Add people
              </Link>
              <span className="block text-sm text-faint">Create invitation links in its settings. Admins can manage it with you.</span>
            </span>
          </Row>
          <Row>
            <span className="min-w-0 flex-1">
              <span className="font-semibold">Start a workroom in it</span>
              <span className="block text-sm text-faint">Switch to it from your account menu, then start a workroom. The organization owns it, not just you.</span>
            </span>
          </Row>
        </Panel>
        <span>
          <Button kind="ghost" onClick={() => setCreated(null)}>
            Create another
          </Button>
        </span>
      </div>
    );
  }

  return (
    <Panel className="max-w-[640px]">
      <form ref={early} onSubmit={submit} className="flex flex-col gap-4 px-[22px] py-5">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="organization-name">Name</Label>
          <Input id="organization-name" value={name} maxLength={MAX_NAME} placeholder="Bakery on Elm, Rivera Labs…" aria-describedby="organization-name-hint" onChange={(event) => setName(event.target.value)} />
          <span id="organization-name-hint" className="text-[12.5px] text-faint">
            People see it on invitations and on its workrooms.
          </span>
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg bg-sunk px-4 py-3 text-sm">
          <dt className="text-muted-foreground">You become</dt>
          <dd>Its first admin</dd>
          <dt className="text-muted-foreground">It owns</dt>
          <dd>The workrooms and agents you put in it</dd>
          <dt className="text-muted-foreground">It can&apos;t see</dt>
          <dd>Your Personal workrooms, or other organizations</dd>
        </dl>
        {problem ? (
          <Notice tone="error" role="alert" className="break-words">
            {problem}
          </Notice>
        ) : null}
        <span className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving} aria-busy={saving}>
            {saving ? "Creating…" : "Create organization"}
          </Button>
          <Button kind="ghost" asChild>
            <Link href="/workrooms" prefetch={false}>
              Cancel
            </Link>
          </Button>
        </span>
      </form>
    </Panel>
  );
}
