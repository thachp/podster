"use client";

import { useState } from "react";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** `again` is the expired-link door: the same email form, asking for a new link. */
type Props = { next: string; providers: { id: string; name: string }[]; email?: boolean; password: boolean; again?: boolean };

async function post(path: string, body: unknown) {
  return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export function SignInForm({ next, providers, email = false, password, again = false }: Props) {
  const [failed, setFailed] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [limited, setLimited] = useState(false);
  const [busy, setBusy] = useState(false);

  async function withProvider(provider: string) {
    setBusy(true);
    setFailed(false);
    const errorCallbackURL = `/sign-in?next=${encodeURIComponent(next)}&error=1`;
    const response = await post("/api/auth/sign-in/social", { provider, callbackURL: next, errorCallbackURL }).catch(() => null);
    const url = response?.ok ? ((await response.json()) as { url?: string }).url : null;
    if (url) return location.assign(url);
    setBusy(false);
    setFailed(true);
  }

  async function withEmail(form: FormData) {
    setBusy(true);
    setFailed(false);
    setLimited(false);
    const response = await post("/api/auth/sign-in/magic-link", { email: form.get("link-email"), next }).catch(() => null);
    setBusy(false);
    if (response?.ok) setLinkSent(true);
    else if (response?.status === 429) setLimited(true);
    else setFailed(true);
  }

  async function withPassword(form: FormData, create: boolean) {
    setBusy(true);
    setFailed(false);
    const fields = { email: form.get("email"), password: form.get("password") };
    const response = await post(create ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email", create ? { ...fields, name: form.get("email") } : fields).catch(() => null);
    if (response?.ok) return location.assign(next);
    setBusy(false);
    setFailed(true);
  }

  return (
    <div className="flex flex-col gap-4">
      {failed ? (
        <Notice tone="error" role="alert">
          That sign-in didn&apos;t work. Please try again.
        </Notice>
      ) : null}
      {providers.length > 0 ? (
        <div className="flex flex-col gap-2">
          {providers.map((provider) => (
            <Button key={provider.id} kind="plain" size="lg" className="w-full" disabled={busy} onClick={() => withProvider(provider.id)}>
              Continue with {provider.name}
            </Button>
          ))}
        </div>
      ) : null}
      {providers.length > 0 && email ? (
        <div aria-hidden className="flex items-center gap-3 text-xs text-faint before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
          or
        </div>
      ) : null}
      {email ? (
        linkSent ? (
          // The same words whoever asked, because the answer doesn't depend on the address.
          <div className="flex flex-col gap-3">
            <div role="status" className="space-y-1">
              <p className="font-semibold">Check your email</p>
              <p className="text-muted-foreground">If that address can sign in with a link, one is on its way, and it works for 5 minutes. You can close this tab.</p>
            </div>
            <Button kind="ghost" className="self-start" onClick={() => setLinkSent(false)}>
              Use another email
            </Button>
          </div>
        ) : (
          // early-input: not needed, its fields are uncontrolled and read with FormData at submit, so React holds no value to lose.
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void withEmail(new FormData(event.currentTarget));
            }}
          >
            {limited ? (
              <Notice tone="error" role="alert">
                Too many sign-in links were asked for. Please try again later.
              </Notice>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="link-email">Email</Label>
              <Input id="link-email" name="link-email" type="email" required autoComplete="email" />
            </div>
            <Button type="submit" size="lg" className="w-full" disabled={busy}>
              {again ? "Email me a new link" : "Email me a link"}
            </Button>
            <p className="text-[12.5px] text-faint">
              The link works once, for 5 minutes.
              {providers.some((provider) => provider.id === "github") ? " With GitHub, Podster gets your name, email address and picture, and nothing from your code." : ""}
            </p>
          </form>
        )
      ) : null}
      {providers.length === 0 && !email && !password ? <p>Sign-in isn&apos;t set up here yet.</p> : null}
      {password ? (
        // early-input: not needed, its fields are uncontrolled and read with FormData at submit, so React holds no value to lose.
        <form
          className="flex flex-col gap-3 rounded-[10px] border border-border p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            void withPassword(new FormData(event.currentTarget), submitter?.value === "create");
          }}
        >
          <p className="text-sm text-muted-foreground">Local run only. The gateway refuses password sign-in on a real hostname.</p>
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" required autoComplete="username" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" required minLength={8} autoComplete="current-password" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy} value="sign-in">
              Sign in
            </Button>
            <Button type="submit" kind="plain" disabled={busy} value="create">
              Create test account
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
