import Link from "next/link";
import { Button } from "@/components/design-system/button";
import { Door } from "@/components/design-system/door";
import { Notice } from "@/components/design-system/layout";
import { safeNext } from "@/lib/safe-next";

export const metadata = { title: "Sign in · Podster" };

/**
 * Where an emailed link lands. It asks for a click, because mail scanners open links, and opening this spends nothing.
 * Only the click reaches the route that uses the token, because the gateway refuses that route from anywhere but here.
 */
export default async function ConfirmEmailLink({ searchParams }: { searchParams: Promise<{ token?: string; next?: string }> }) {
  const { token, next } = await searchParams;
  const destination = safeNext(next);
  return (
    <Door title="Sign in to Podster" description={token ? "Continue only if you asked for this link. It signs this browser in to the account of whoever asked for it." : undefined}>
      {token ? (
        <form method="get" action="/api/auth/magic-link/verify" className="flex flex-col gap-3">
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="callbackURL" value={destination} />
          <input type="hidden" name="errorCallbackURL" value={`/sign-in?next=${encodeURIComponent(destination)}&error=1`} />
          <Button type="submit" size="lg" className="w-full">
            Continue to Podster
          </Button>
          <p className="text-[12.5px] text-faint">Didn&apos;t ask for it? Close this tab. Nobody is signed in until someone presses Continue.</p>
        </form>
      ) : (
        <>
          <Notice tone="error" role="alert">
            This link isn&apos;t complete. Please ask for a new one on the sign-in page.
          </Notice>
          <Button asChild kind="plain" size="lg">
            <Link href={`/sign-in?next=${encodeURIComponent(destination)}`} prefetch={false}>
              Go to sign-in
            </Link>
          </Button>
        </>
      )}
    </Door>
  );
}
