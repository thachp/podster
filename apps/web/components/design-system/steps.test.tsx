import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Step, Steps } from "./steps";

describe("Steps", () => {
  const steps = () =>
    render(
      <Steps label="Add an agent">
        <Step n={1} state="done" title="Name it" summary="Laptop runner">
          Never shown once done
        </Step>
        <Step n={2} state="now" title="Run Runner">
          <button type="button">Copy</button>
        </Step>
        <Step n={3} state="later" title="Confirm">
          Not yet shown
        </Step>
      </Steps>,
    );

  it("is an ordered list named by what it walks through, one item per step", () => {
    steps();
    const list = screen.getByRole("list", { name: "Add an agent" });
    expect(list.tagName).toBe("OL");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  });

  it("marks only the current step, and says each step's state in words", () => {
    steps();
    const [done, now, later] = screen.getAllByRole("listitem");
    expect(now).toHaveAttribute("aria-current", "step");
    expect(done).not.toHaveAttribute("aria-current");
    expect(later).not.toHaveAttribute("aria-current");
    expect(done).toHaveTextContent("Name it, Done");
    expect(now).toHaveTextContent("Run Runner, Current step");
    expect(later).toHaveTextContent("Confirm, Not yet");
  });

  it("shows a done step's summary and only the current step's body", () => {
    steps();
    expect(screen.getByText("Laptop runner")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(screen.queryByText("Never shown once done")).toBeNull();
    expect(screen.queryByText("Not yet shown")).toBeNull();
  });

  it("is never orange", () => {
    const { container } = steps();
    expect(container.innerHTML).not.toMatch(/need/);
  });
});
