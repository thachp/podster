import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FileStateBadge } from "./file-state-badge";

describe("FileStateBadge", () => {
  it.each([
    ["uploading", "Uploading"],
    ["scanning", "Scanning"],
    ["ready", "Ready"],
    ["blocked", "Blocked"],
    ["failed", "Scan failed"],
    ["removed", "Removed"],
    [null, "Unavailable"],
    ["toString", "Unavailable"],
  ])("labels %s as %s, with a dot that isn't read out", (state, label) => {
    const { container } = render(<FileStateBadge state={state} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.querySelector("[data-slot=status] > span")).toHaveAttribute("aria-hidden");
  });
});
