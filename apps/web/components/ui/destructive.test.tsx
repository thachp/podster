import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge } from "./badge";
import { Button } from "./button";
import { Input } from "./input";

// Orange means "needs you". A destructive action is orange text on an outline, as the demo's `.btn.danger` is, so it never
// looks like Approve; an invalid field is marked in the text colour. These pin the classes, since the browser run can't tell
// one orange from another.
const classes = (element: HTMLElement) => element.className.split(/\s+/);
const orangeFill = (name: string) => /(?:^|:)(?:bg|border|ring)-(?:destructive|need)\b/.test(name);

describe("destructive and invalid", () => {
  it("draws a destructive button as an outline with orange text, never an orange fill", () => {
    render(<Button variant="destructive">Disconnect</Button>);
    const button = classes(screen.getByRole("button", { name: "Disconnect" }));
    expect(button).toEqual(expect.arrayContaining(["border", "bg-surface", "text-destructive"]));
    expect(button.filter(orangeFill)).toEqual([]);
  });

  it("draws a destructive badge the same way", () => {
    render(<Badge variant="destructive">Removed</Badge>);
    const badge = classes(screen.getByText("Removed"));
    expect(badge).toEqual(expect.arrayContaining(["bg-surface", "text-destructive"]));
    expect(badge.filter(orangeFill)).toEqual([]);
  });

  it("marks an invalid field in the text colour, not orange", () => {
    render(<Input aria-label="Address" aria-invalid />);
    const input = classes(screen.getByRole("textbox", { name: "Address" }));
    expect(input).toContain("aria-invalid:border-foreground");
    expect(input.filter(orangeFill)).toEqual([]);
    expect(input.filter((name) => name.includes("destructive"))).toEqual([]);
  });

  it("keeps every other button kind free of orange", () => {
    for (const variant of ["default", "outline", "secondary", "ghost", "link"] as const) {
      const { unmount } = render(<Button variant={variant}>Go</Button>);
      expect(classes(screen.getByRole("button", { name: "Go" })).filter((name) => /destructive|need/.test(name)), variant).toEqual([]);
      unmount();
    }
  });
});
