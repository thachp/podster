import { SettingsList, SettingsRow } from "@/components/design-system/layout";
import { requireSession } from "@/lib/gateway/server";

export default async function Profile() {
  const { user } = await requireSession("/settings/profile");
  return (
    <section className="space-y-3">
      <h1 className="text-xl font-semibold">Profile</h1>
      <SettingsList>
        <SettingsRow label="Name" description="From how you signed in. You can't change it here.">
          <p className="pt-1 break-words">{user.name}</p>
        </SettingsRow>
        <SettingsRow label="Email" description="Where sign-in links go. It also comes from how you signed in.">
          <p className="pt-1 break-words">{user.email}</p>
        </SettingsRow>
      </SettingsList>
      <p className="text-sm text-muted-foreground">Log out from the profile menu.</p>
    </section>
  );
}
