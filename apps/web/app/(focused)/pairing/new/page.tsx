import { webEnv } from "@/lib/gateway/env";
import { requireSession } from "@/lib/gateway/server";
import { PairingHeader } from "../pairing-steps";
import { StartPairing } from "./start-pairing";

export const metadata = { title: "Add an agent · Podster" };

/** A person starts pairing Runner for a new agent in the organization they act in (M7 step 5). The gateway decides. */
export default async function Page() {
  await requireSession("/pairing/new");
  return (
    <section className="space-y-4">
      <PairingHeader />
      <StartPairing gateway={webEnv().GATEWAY_URL} />
    </section>
  );
}
