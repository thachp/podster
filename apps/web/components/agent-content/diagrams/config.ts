/**
 * Mermaid's configuration, set once in the renderer frame and never by a diagram (docs/spec/MERMAID.md D2.6, D5). The
 * frame script and the parse worker import this, and neither is in the dashboard's own bundle.
 */

import type { DiagramTheme } from "./protocol";

export type { DiagramTheme };

/** The demo's hand-drawn diagrams' colours, from Podster's tokens. No orange: orange means only "this needs you". */
export const PALETTE = {
  light: { text: "#14161b", muted: "#535967", fill: "#eef0f3", stroke: "#7e848f", header: "#e3e6eb", surface: "#ffffff" },
  dark: { text: "#e9ebef", muted: "#a3a9b5", fill: "#1c2028", stroke: "#666d79", header: "#262b34", surface: "#16191f" },
} as const;

/** The image can't load web fonts, so drawing measures with the same system stack the image then uses (D5). */
export const FONT_FAMILY = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

export function themeVariables(theme: DiagramTheme) {
  const c = PALETTE[theme];
  return {
    darkMode: theme === "dark",
    background: c.surface,
    fontFamily: FONT_FAMILY,
    fontSize: "13px",
    primaryColor: c.fill,
    primaryTextColor: c.text,
    primaryBorderColor: c.stroke,
    secondaryColor: c.header,
    secondaryTextColor: c.text,
    secondaryBorderColor: c.stroke,
    tertiaryColor: c.surface,
    tertiaryTextColor: c.text,
    tertiaryBorderColor: c.stroke,
    textColor: c.text,
    lineColor: c.muted,
    mainBkg: c.fill,
    nodeBorder: c.stroke,
    nodeTextColor: c.text,
    clusterBkg: c.surface,
    clusterBorder: c.stroke,
    titleColor: c.text,
    edgeLabelBackground: c.surface,
    actorBkg: c.fill,
    actorBorder: c.stroke,
    actorTextColor: c.text,
    actorLineColor: c.stroke,
    signalColor: c.muted,
    signalTextColor: c.text,
    labelBoxBkgColor: c.fill,
    labelBoxBorderColor: c.stroke,
    labelTextColor: c.text,
    loopTextColor: c.text,
    noteBkgColor: c.header,
    noteTextColor: c.text,
    noteBorderColor: c.stroke,
    activationBkgColor: c.header,
    activationBorderColor: c.stroke,
    sequenceNumberColor: c.surface,
    classText: c.text,
    attributeBackgroundColorOdd: c.surface,
    attributeBackgroundColorEven: c.fill,
    stateBkg: c.fill,
    stateLabelColor: c.text,
    compositeBackground: c.surface,
    compositeTitleBackground: c.header,
    altBackground: c.header,
    specialStateColor: c.muted,
    innerEndBackground: c.muted,
    transitionColor: c.muted,
    transitionLabelColor: c.text,
    relationColor: c.muted,
    relationLabelColor: c.text,
    relationLabelBackground: c.surface,
  };
}

/** Mermaid's `secure` keys: what `initialize` alone may set. Mermaid's own defaults are kept, and these are added. */
export const SECURE_KEYS = ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "deterministicIds", "suppressErrorRendering", "htmlLabels", "theme", "themeVariables", "themeCSS", "fontFamily", "dompurifyConfig", "layout", "look", "flowchart", "sequence", "er", "class", "state", "darkMode", "handDrawnSeed", "elk"];

/** The whole configuration for one theme. */
export function mermaidConfig(theme: DiagramTheme) {
  return {
    startOnLoad: false,
    securityLevel: "strict" as const,
    // Mermaid 12 lays out with ELK by default. The frame doesn't carry ELK (S0), so dagre is set, and diagrams can't change it.
    layout: "dagre",
    look: "classic" as const,
    htmlLabels: false,
    flowchart: { htmlLabels: false, useMaxWidth: false },
    sequence: { useMaxWidth: false },
    er: { useMaxWidth: false },
    class: { htmlLabels: false, useMaxWidth: false },
    state: { useMaxWidth: false },
    maxTextSize: 8_000,
    maxEdges: 300,
    deterministicIds: true,
    deterministicIDSeed: "podster",
    suppressErrorRendering: true,
    theme: "base" as const,
    themeVariables: themeVariables(theme),
    fontFamily: FONT_FAMILY,
    logLevel: 5 as const,
    secure: SECURE_KEYS,
  };
}
