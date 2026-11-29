/**
 * A person's theme on this browser: a per-viewer convenience, like the organization cookie, and nothing the gateway sees. The
 * root layout renders it as `data-theme` on `<html>`, so the first paint is right without an inline script. No cookie, or one
 * this doesn't recognize, means System: no attribute, and the CSS follows `prefers-color-scheme`.
 */
export const THEME_COOKIE = "podster-theme";

export type SavedTheme = "light" | "dark";

/** Exactly `light` or `dark`; anything else, a client's own value included, is System. */
export const savedTheme = (value: string | null | undefined): SavedTheme | undefined => (value === "light" || value === "dark" ? value : undefined);

export type ThemeChoice = SavedTheme | "system";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

/** The cookie line that saves a choice on this browser, or forgets it for System. Only ever `light` or `dark` is written. */
export function themeCookie(choice: ThemeChoice, secure: boolean) {
  const flags = `; path=/; samesite=lax${secure ? "; secure" : ""}`;
  return choice === "system" ? `${THEME_COOKIE}=${flags}; max-age=0` : `${THEME_COOKIE}=${choice}${flags}; max-age=${YEAR_SECONDS}`;
}
