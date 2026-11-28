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
  ])("labels %s as %s, with a mark that isn't read out", (state, label) => {
    const { container } = render(<FileStateBadge state={state} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.querySelector("[data-slot=status] > [aria-hidden]")).toHaveAttribute("aria-hidden", "true");
  });

  it("marks a refused or failed scan as failed, so it doesn't look like a removed file", () => {
    for (const state of ["blocked", "failed"]) {
      const { container, unmount } = render(<FileStateBadge state={state} />);
      expect(container.querySelector("[data-slot=status]"), state).toHaveAttribute("data-meaning", "failed");
      unmount();
    }
    const { container } = render(<FileStateBadge state="removed" />);
    expect(container.querySelector("[data-slot=status]")).toHaveAttribute("data-meaning", "neutral");
  });
});
