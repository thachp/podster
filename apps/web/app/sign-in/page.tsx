import { redirect } from "next/navigation";
import { Door } from "@/components/design-system/door";
import { Notice } from "@/components/design-system/layout";
import { webEnv } from "@/lib/gateway/env";
import { getSession } from "@/lib/gateway/server";
import { safeNext } from "@/lib/safe-next";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Sign in · Podster" };

/** GitHub only: Google and X wait (decision 262), so a provider the gateway also knows gets no button here. */
const PROVIDER_NAMES: Record<string, string> = { github: "GitHub" };

/**
 * Better Auth sends a used or expired emailed link back with exactly this code, before it looks at any account, so saying
 * the link has expired says nothing about the address. Every other failure keeps the one fixed sentence it had.
 */
const SPENT_LINK = "INVALID_TOKEN";

export default async function SignIn({ searchParams }: { searchParams: Promise<{ next?: string; error?: string | string[] }> }) {
  const { next, error } = await searchParams;
  const destination = safeNext(next);
  if (await getSession()) redirect(destination);
  const { SIGN_IN_PROVIDERS, LOCAL_PASSWORD_SIGNIN } = webEnv();
  const providers = SIGN_IN_PROVIDERS.split(",")
    .map((id) => id.trim())
    .filter((id) => id in PROVIDER_NAMES)
    .map((id) => ({ id, name: PROVIDER_NAMES[id] }));
  const email = SIGN_IN_PROVIDERS.split(",").some((id) => id.trim() === "email");
  const spent = email && error === SPENT_LINK;
  return (
    <Door
      title={spent ? "This link has expired" : "Sign in or create an account"}
      description={spent ? "Sign-in links work once, for 5 minutes. Ask for a new one with the same address." : "New or returning, it's the same. There's no password."}
    >
      {/* Fixed text, so a link can't put its own words on this page. */}
      {error !== undefined && !spent ? (
        <Notice tone="error" role="alert">
          That sign-in didn&apos;t finish. Please try again, using the account you first signed in with, which needs a verified email.
        </Notice>
      ) : null}
      <SignInForm next={destination} providers={spent ? [] : providers} email={email} password={LOCAL_PASSWORD_SIGNIN === "true"} again={spent} />
    </Door>
  );
}
