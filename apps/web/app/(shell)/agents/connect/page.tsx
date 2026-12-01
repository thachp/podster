import { runnerProviders } from "@/app/(focused)/pairing/model";
import { webEnv } from "@/lib/gateway/env";
import { getIdentity } from "@/lib/gateway/server";
import { ConnectSheet } from "./connect-sheet";

export default async function Connect() {
  const identity = await getIdentity();
  // Unknown isn't refused: the gateway still decides at consent, claim or pairing.
  const canConnect = identity.ok ? identity.data.admin_orgs.length > 0 : true;
  const env = webEnv();
  return <ConnectSheet gatewayUrl={env.GATEWAY_URL.replace(/\/+$/, "")} canConnect={canConnect} providers={runnerProviders(env.RUNNER_PROVIDERS)} />;
}
