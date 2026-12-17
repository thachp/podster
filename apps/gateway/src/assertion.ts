import { importJWK, SignJWT, type JWK } from "jose";

export const KEY_ID_DEFAULT = "gateway-1";

/** Who the caller is, never what they may do. */
export type Identity =
  | { kind: "agent"; id: string; org: string; generation: number; spends?: { key: string; expiresAt: number }; linker?: { person: string; since: number; admin?: boolean }; runnerPairing?: RunnerPairing }
  | { kind: "person"; id: string; org: string; orgs: string[]; adminOrgs: string[]; orgSince: Record<string, number>; targetMember?: { person: string; orgs: Record<string, number> }; departure?: { person: string; org: string; left_at: number }; upstreamLink?: UpstreamLink; orgDeletion?: OrgDeletionFacts; verifiedEmail?: string; agentLink?: AgentLink };

/**
 * A fact from the plugin's run of a capability (issue 1046), set only on a Runner pairing's call of a Runner rules tool: the
 * plugin agent the call came from, on a Runner pairing's host, and the capability the plugin found it holds. It grants
 * nothing: the API asks the agent's own Principal whether its pairing links that plugin agent now, and decides.
 */
export type RunnerPairing = { plugin_agent: string; capability: string };

/**
 * A fact from the directory, set only by the gateway's own disconnect route (issue 887's staging follow-up): this person
 * linked a credential of this agent at `since`, in milliseconds, and still holds that link. It grants nothing: the agent's
 * Principal checks it and decides.
 */
export type AgentLink = { agent: string; since: number };

/**
 * The GitHub IDs the gateway's link handler just read with the person's own token (issue 741): the installation
 * `GET /user/installations` listed, and the repository its list for the person holds. Only that handler sets it.
 */
export type UpstreamLink = { installation_id: number; upstream_repo_id: number };

/** Directory facts for one organization's delete (decision 278). Only the gateway's own delete route sets them. */
export type OrgDeletionFacts = { org: string; name: string; personal: boolean; caller_is_member: boolean; caller_is_admin: boolean; caller_is_original_creator: boolean; admin_count: number; agents: string[]; check_only?: boolean };

let cached: { source: string; key: CryptoKey | Uint8Array; kid: string } | undefined;

async function signingKey(jwkJson: string) {
  if (cached?.source !== jwkJson) {
    const jwk = JSON.parse(jwkJson) as JWK;
    cached = { source: jwkJson, key: (await importJWK(jwk, "EdDSA")) as CryptoKey, kid: jwk.kid ?? KEY_ID_DEFAULT };
  }
  return cached;
}

export async function mintAssertion(identity: Identity, jwkJson: string): Promise<string> {
  const { key, kid } = await signingKey(jwkJson);
  const claims = identity.kind === "agent"
    ? { kind: "agent", org: identity.org, gen: identity.generation, ...(identity.spends ? { agent_jti: identity.spends.key, agent_jti_exp: identity.spends.expiresAt } : {}), ...(identity.linker ? { linker: identity.linker } : {}), ...(identity.runnerPairing ? { runner_pairing: { plugin_agent: identity.runnerPairing.plugin_agent, capability: identity.runnerPairing.capability } } : {}) }
    : { kind: "person", org: identity.org, orgs: identity.orgs, admin_orgs: identity.adminOrgs, org_since: identity.orgSince, ...(identity.targetMember ? { target_member: identity.targetMember } : {}), ...(identity.departure ? { departure: identity.departure } : {}), ...(identity.upstreamLink ? { upstream_link: { installation_id: identity.upstreamLink.installation_id, upstream_repo_id: identity.upstreamLink.upstream_repo_id } } : {}), ...(identity.orgDeletion ? { org_deletion: identity.orgDeletion } : {}), ...(identity.verifiedEmail ? { verified_email: identity.verifiedEmail } : {}), ...(identity.agentLink ? { agent_link: { agent: identity.agentLink.agent, since: identity.agentLink.since } } : {}) };
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer("podster-gateway")
    .setAudience("podster-api")
    .setSubject(identity.id)
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(key);
}

/**
 * The public room page's assertion (ADR 0008): `kind: "public"`, with no subject, organization or anything else. Only
 * `PublicReads` mints it, from nothing a client sends, and the API takes it on that one route.
 */
export async function mintPublicAssertion(jwkJson: string): Promise<string> {
  const { key, kid } = await signingKey(jwkJson);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "public" })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer("podster-gateway")
    .setAudience("podster-api")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(key);
}

/**
 * A provider webhook delivery's assertion (M5 step 5, ADR 0009): `kind: "provider_delivery"`, the provider, its delivery ID
 * and the SHA-256 of the exact body sent with it. It names no one. Only the webhook route mints it, after the provider's
 * signature checks out, and the API takes it on its one delivery route for that provider: GitHub's deliveries, and Stripe's
 * nudges (issue 846, slice P3), where `delivery` is the event's ID.
 */
export async function mintProviderDelivery(provider: "github" | "stripe", delivery: string, bodySha256: string, jwkJson: string): Promise<string> {
  const { key, kid } = await signingKey(jwkJson);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "provider_delivery", provider, delivery, body_sha256: bodySha256 })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer("podster-gateway")
    .setAudience("podster-api")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(key);
}

/**
 * Runner's pairing redemption's assertion (M7 step 5; decision 222): `kind: "pairing_redeem"`, the session's agent, the
 * RFC 7638 thumbprint of the key whose proof the gateway verified, the proof's own ID and expiry, and the SHA-256 of the
 * exact body sent with it. It names no one. Only the pairing redeem route mints it, after the proof checks out, and the
 * API takes it on its one redemption route (`podster_assertion::verify_pairing_redeem`).
 */
export async function mintPairingRedeem(proof: { agentId: string; keyThumbprint: string; proofJti: string; proofExp: number; bodySha256: string }, jwkJson: string): Promise<string> {
  const { key, kid } = await signingKey(jwkJson);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "pairing_redeem", agent_id: proof.agentId, key_thumbprint: proof.keyThumbprint, proof_jti: proof.proofJti, proof_exp: proof.proofExp, body_sha256: proof.bodySha256 })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer("podster-gateway")
    .setAudience("podster-api")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(key);
}

/**
 * The pairing expiry sweep's service assertion (M7 step 5(c), ruling L1 on #453): `kind: "pairing_sweep"`, the person
 * whose own list of started sessions the cron reads or settles, and the SHA-256 of the exact body sent. It's no one's
 * identity: no organization or role. Only the cron mints it, and the API takes it on the sweep's two routes alone
 * (`podster_assertion::verify_pairing_sweep`).
 */
export async function mintPairingSweep(personId: string, bodySha256: string, jwkJson: string): Promise<string> {
  const { key, kid } = await signingKey(jwkJson);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "pairing_sweep", person_id: personId, body_sha256: bodySha256 })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer("podster-gateway")
    .setAudience("podster-api")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(key);
}

/**
 * Operator alert emails' service assertion (OPERATOR-ALERTS.md, ruling 123): `kind: "operator_alerts"`, the one route it is
 * for (`claim` or `ack`), and the SHA-256 of the exact body sent. It names no one: the API reads the operators from its own
 * `OPERATORS`. Only the alerts cron mints it, and the API takes it on those two routes alone
 * (`podster_assertion::verify_operator_alerts`).
 */
export async function mintOperatorAlerts(route: "claim" | "ack", bodySha256: string, jwkJson: string): Promise<string> {
  const { key, kid } = await signingKey(jwkJson);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "operator_alerts", route, body_sha256: bodySha256 })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer("podster-gateway")
    .setAudience("podster-api")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(key);
}

/**
 * A host token's spend (issue 724): `kind: "host_token_spend"`, the SHA-256 key of the Agent Auth host token's issuer and
 * ID, and when the plugin stops accepting that token. It names no one. Only agent registration mints it, before the plugin
 * reads the token, and the API takes it on its one route (`podster_assertion::verify_host_token_spend`), where it can only
 * refuse.
 */
export async function mintHostTokenSpend(spend: { key: string; expiresAt: number }, jwkJson: string): Promise<string> {
  const { key, kid } = await signingKey(jwkJson);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "host_token_spend", token_key: spend.key, token_exp: spend.expiresAt })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer("podster-gateway")
    .setAudience("podster-api")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(key);
}
