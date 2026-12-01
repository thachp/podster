/**
 * A workroom's Settings (after `apps/demo`'s `settingsPage()`, demo commits f0eef072 and 698b46c0): one Sidebar item with
 * three sections behind a header button group, as Ship has. The URL holds the section as `?section=`, and General, the
 * first, has none.
 */
export type SettingsSection = "general" | "rules" | "code";

export const SETTINGS_SECTIONS: { value: SettingsSection; label: string }[] = [
  { value: "general", label: "General" },
  { value: "rules", label: "Rules" },
  { value: "code", label: "Code and releases" },
];

/** Anything but a known section is General, so an old or mistyped link still lands somewhere. */
export const settingsSectionOf = (value: string | string[] | null | undefined): SettingsSection => (value === "rules" || value === "code" ? value : "general");

export const settingsSectionLabel = (section: SettingsSection) => SETTINGS_SECTIONS.find((entry) => entry.value === section)?.label ?? "General";

/** A link to one section of a room's Settings. */
export const settingsHref = (roomId: string, section: SettingsSection = "general") => `/w/${encodeURIComponent(roomId)}/settings${section === "general" ? "" : `?section=${section}`}`;

/** Where who can see a room is changed: General's "Who can see it" row, which opens when the page's hash names it (issue 739). */
export const VISIBILITY_ROW = "general-visibility";
export const visibilityHref = (roomId: string) => `${settingsHref(roomId)}#${VISIBILITY_ROW}`;
