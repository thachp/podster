import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NextStep } from "./next-step";

describe("NextStep", () => {
  it("is a region named by what's next", () => {
    render(<NextStep kind="Ready for your review" needsYou={false}>Submission 2 waits.</NextStep>);
    expect(screen.getByRole("region", { name: "Next step: Ready for your review" })).toHaveTextContent("Submission 2 waits.");
  });

  it("is orange only with the server's answer for this viewer", () => {
    const { container, rerender } = render(<NextStep kind="Ready for your review" needsYou={false} />);
    expect(container.querySelector('[data-slot="next-step"]')).toHaveAttribute("data-needs-you", "false");
    expect(container.querySelector("[data-slot=\"next-step\"]")?.className).not.toMatch(/need/);
    rerender(<NextStep kind="Ready for your review" needsYou />);
    expect(container.querySelector('[data-slot="next-step"]')).toHaveAttribute("data-needs-you", "true");
  });
});
