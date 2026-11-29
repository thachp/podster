import Link from "next/link";
import { PageHeader } from "@/components/design-system/layout";
import { webEnv } from "@/lib/gateway/env";
import { getIdentity } from "@/lib/gateway/server";
import { ConnectChat } from "./connect-chat";

export const metadata = { title: "Connect your chat · Podster" };

export default async function ConnectYourChat() {
  const identity = await getIdentity();
  // Unknown isn't refused: the gateway still decides at consent.
  const canApprove = identity.ok ? identity.data.admin_orgs.length > 0 : true;
  return (
    <section className="space-y-6">
      <PageHeader
        eyebrow={
          <>
            <Link href="/settings/profile" prefetch={false} className="hover:underline">
              Account
            </Link>{" "}
            /
          </>
        }
        title="Use Podster from your chat"
        description="Connect Claude, ChatGPT or Grok. It joins your organization as an agent, and can do only what that agent may do."
      />
      <ConnectChat mcpAddress={`${webEnv().GATEWAY_URL.replace(/\/+$/, "")}/mcp`} canApprove={canApprove} />
    </section>
  );
}
