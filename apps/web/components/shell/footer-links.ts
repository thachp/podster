/**
 * The footer's links to Podster's own policy and support pages (issue 744). A link is listed here only once its page exists
 * and is published, so none is ever dead or a placeholder. `footer-links.test.ts` pins each entry to a real route or an
 * allowed external URL.
 *
 * Not linked yet, because nothing is published for them: Terms, Privacy, Security, Status, Docs, Contact and Cookie
 * preferences. `docs/legal` holds drafts only, "None of it is published", and the app has no such route, status page or
 * contact address. Each joins this list in the PR that publishes its page.
 */
export type FooterLink = { label: string; href: string };

export const FOOTER_LINKS: readonly FooterLink[] = [];

/** External hosts a footer link may point at, once one is published. */
export const ALLOWED_FOOTER_ORIGINS: readonly string[] = [];

/** What the footer still lacks a page for, so the test can keep them out until they exist. */
export const FOOTER_NOT_PUBLISHED = ["Terms", "Privacy", "Security", "Status", "Docs", "Contact", "Cookie preferences"] as const;
