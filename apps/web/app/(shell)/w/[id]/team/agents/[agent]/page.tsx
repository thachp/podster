import { notFound, redirect } from "next/navigation";
import { profilePath } from "../../../../../agents/model";

const AGENT_ID = /^[\w-]{1,128}$/;

/**
 * An agent's page in the room was folded into its one profile (issue 784), so a link kept from before lands there. The
 * profile reads this room first, and again like every other room of the viewer's, showing its work only as far as the
 * room's own reads give it to this viewer. Nothing is read here, so this says nothing about the room or the agent.
 */
export default async function AgentInRoom({ params }: { params: Promise<{ id: string; agent: string }> }) {
  const { id, agent } = await params;
  if (!AGENT_ID.test(agent)) notFound();
  redirect(profilePath(agent, id));
}
