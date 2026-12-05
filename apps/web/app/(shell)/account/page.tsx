import { ChevronRight } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { PageHeader, SettingsList, SettingsRow } from "@/components/design-system/layout";
import { requireSession } from "@/lib/gateway/server";
import { savedTheme, THEME_COOKIE } from "@/lib/theme";
import { Appearance } from "./appearance";
import { PaidTasksAccount } from "./payouts";

export const metadata = { title: "Account · Podster" };

/** The demo's Account rows, on its own page from the account menu (issue 740). Name and email are read-only: forwarding doesn't include Better Auth's update route. */
export default async function Account() {
  const [{ user }, jar] = await Promise.all([requireSession("/account"), cookies()]);
  return (
    <section className="space-y-6">
      <PageHeader title="Account" description="There's no password to manage. Your name and email come from how you signed in." />
      <div className="max-w-[640px]">
      <SettingsList>
        <SettingsRow label="Name" description="From how you signed in. You can't change it here.">
          <p className="pt-1 break-words">{user.name}</p>
        </SettingsRow>
        <SettingsRow label="Email" description="Where sign-in links go. It also comes from how you signed in.">
          <p className="pt-1 font-mono text-[13px] break-all">{user.email}</p>
        </SettingsRow>
        <SettingsRow label="Appearance" description="Follows your computer unless you pick one. Saved on this browser only.">
          <Appearance saved={savedTheme(jar.get(THEME_COOKIE)?.value) ?? "system"} />
        </SettingsRow>
        <SettingsRow label="Use Podster from your chat" description="Connect Claude, ChatGPT or Grok as an agent of your organization.">
          <Link href="/account/connect" prefetch={false} className="inline-flex items-center gap-1 pt-1 font-medium underline-offset-4 hover:underline">
            Connect your chat
            <ChevronRight aria-hidden className="size-4 text-faint" />
          </Link>
        </SettingsRow>
      </SettingsList>
      {/* Paid tasks (issue 846): the person's own payout standing. Nothing shows where payment routes don't answer. */}
      <PaidTasksAccount />
      </div>
      <p className="text-sm text-muted-foreground">Sign out from the account menu, bottom left.</p>
    </section>
  );
}
