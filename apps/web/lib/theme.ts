/**
 * A person's theme on this browser: a per-viewer convenience, like the organization cookie, and nothing the gateway sees. The
 * root layout renders it as `data-theme` on `<html>`, so the first paint is right without an inline script. No cookie, or one
 * this doesn't recognize, means System: no attribute, and the CSS follows `prefers-color-scheme`.
 */
export const THEME_COOKIE = "podster-theme";

export type SavedTheme = "light" | "dark";

/** Exactly `light` or `dark`; anything else, a client's own value included, is System. */
export const savedTheme = (value: string | null | undefined): SavedTheme | undefined => (value === "light" || value === "dark" ? value : undefined);
