import { redirect } from "next/navigation";

type Query = Record<string, string | string[] | undefined>;

/**
 * Account, Organization and Notifications were tabs under `/settings` until each became its own page (issue 740). Old links,
 * bookmarks and emails keep working: each old address sends the browser to the new one, with its query kept.
 */
export const MOVED: Record<string, string> = {
  "/settings": "/account",
  "/settings/profile": "/account",
  "/settings/connect": "/account/connect",
  "/settings/organization": "/organization",
  "/settings/notifications": "/notifications",
};

/** The new address for an old one, with the same query. */
export function movedHref(to: string, query: Query = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(key, one);
  const rest = search.toString();
  return rest ? `${to}?${rest}` : to;
}

export async function moved(from: keyof typeof MOVED, searchParams?: Promise<Query>): Promise<never> {
  redirect(movedHref(MOVED[from], searchParams ? await searchParams : {}));
}
