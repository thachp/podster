import { redirect } from "next/navigation";

/**
 * Add an agent is one Sheet now, with Runner pairing first (issue 746, the owner's ruling of 2026-11-20). This address
 * stays for old links and lands there.
 */
export default function Page() {
  redirect("/agents/connect");
}
