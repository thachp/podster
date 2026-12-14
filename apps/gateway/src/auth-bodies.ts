/**
 * The fields each sign-in and connect body may name (architect 2026-12-13): a consent decision, an agent's claim, on the
 * application host and on this one, a request for a sign-in link, and this host's own consent and sign-in forms. A body
 * that names any other field is refused with 400 `invalid_argument`, but only after the route's own checks, so whoever
 * those refuse gets the same answer with or without one. packages/contracts (org-bodies.mjs) checks these lists name exactly auth-routes.yaml's properties.
 */
export const AUTH_BODY_FIELDS = {
  decideConsent: ["decision", "oauth_query", "org_id", "link_agent_id", "agent_name"],
  decideClaim: ["decision", "agent_id", "user_code", "org_id", "name", "link_agent_id"],
  claimAgent: ["agent_id", "user_code", "org_id", "name", "link_agent_id"],
  requestEmailSignInLink: ["email", "next"],
  approveConsentForm: ["oauth_query", "org_id", "link_agent_id", "agent_name"],
  startProviderSignIn: ["provider", "next"],
} as const;
