"use client";

import { useState } from "react";
import { ButtonGroup } from "@/components/design-system/controls";
import { themeCookie, type ThemeChoice } from "@/lib/theme";

const CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/**
 * Light, Dark or System on this browser. The choice is a first-party cookie, which the root layout renders as `data-theme`
 * on the server from the next load on; here it also changes the attribute at once, from React, so nothing waits for a reload.
 */
export function Appearance({ saved }: { saved: ThemeChoice }) {
  const [choice, setChoice] = useState(saved);
  function choose(next: ThemeChoice) {
    document.cookie = themeCookie(next, location.protocol === "https:");
    if (next === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = next;
    setChoice(next);
  }
  return <ButtonGroup label="Appearance" items={CHOICES} value={choice} onChange={choose} size="lg" />;
}
