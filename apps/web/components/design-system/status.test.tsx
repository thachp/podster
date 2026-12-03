import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Count, Status, Track } from "./status";

const classes = (element: Element | null) => (element?.getAttribute("class") ?? "").split(/\s+/);
const dotOf = (word: string) => screen.getByText(word).querySelector("[aria-hidden]");

describe("Status", () => {
  it.each([
    ["planned", "bg-planned"],
    ["building", "bg-build"],
    ["done", "bg-done"],
    ["neutral", "bg-muted-foreground"],
  ] as const)("says %s in words, with a dot that isn't read out", (meaning, dot) => {
    render(<Status meaning={meaning}>Word for {meaning}</Status>);
    expect(screen.getByText(`Word for ${meaning}`)).toHaveTextContent(`Word for ${meaning}`);
    expect(dotOf(`Word for ${meaning}`)).toHaveAttribute("aria-hidden", "true");
    expect(classes(dotOf(`Word for ${meaning}`))).toContain(dot);
    expect(classes(screen.getByText(`Word for ${meaning}`)).filter((name) => name.includes("need"))).toEqual([]);
  });

  it("sets a failure apart from neutral without orange: text colour, medium weight and a hidden cross", () => {
    render(
      <>
        <Status meaning="failed">Deployment failed</Status>
        <Status meaning="neutral">Declined</Status>
      </>,
    );
    const failed = screen.getByText("Deployment failed");
    const neutral = screen.getByText("Declined");
    expect(classes(failed)).toEqual(expect.arrayContaining(["text-foreground", "font-medium"]));
    expect(classes(neutral)).toContain("text-muted-foreground");
    expect(classes(neutral)).not.toContain("text-foreground");
    const cross = failed.querySelector("svg");
    expect(cross).toHaveAttribute("aria-hidden", "true");
    expect(cross).toHaveAttribute("data-mark", "failed");
    expect(neutral.querySelector("svg")).toBeNull();
    expect([...classes(failed), ...classes(cross)].filter((name) => name.includes("need") || name.includes("destructive"))).toEqual([]);
  });

  it("is orange only when the caller passes the server's answer that it needs this viewer", () => {
    const { rerender } = render(
      <Status meaning="needs-you" needsYou>
        Your review
      </Status>,
    );
    expect(screen.getByText("Your review")).toHaveAttribute("data-meaning", "needs-you");
    expect(classes(dotOf("Your review"))).toContain("bg-need");
    rerender(
      <Status meaning="needs-you" needsYou={false}>
        Your review
      </Status>,
    );
    expect(screen.getByText("Your review")).toHaveAttribute("data-meaning", "neutral");
    expect([...classes(dotOf("Your review")), ...classes(screen.getByText("Your review"))].filter((name) => name.includes("need"))).toEqual([]);
  });

  it("never puts itself on a well, so the planned dot keeps its contrast", () => {
    render(<Status meaning="planned">Planned</Status>);
    expect(classes(screen.getByText("Planned")).filter((name) => /^bg-/.test(name))).toEqual([]);
    // Nothing in the design system that draws a tint wraps a Status.
    const folder = join(process.cwd(), "components", "design-system");
    for (const file of readdirSync(folder).filter((name) => /\.tsx$/.test(name) && !name.includes(".test.") && name !== "status.tsx")) {
      const text = readFileSync(join(folder, file), "utf8");
      if (/\bbg-(?:sunk|muted|accent|secondary)\b/.test(text)) expect(text, file).not.toMatch(/<Status\b/);
    }
  });
});

describe("Track", () => {
  it("is hidden from assistive technology, since the stage word beside it says the same", () => {
    const { container } = render(<Track stage="building" />);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll("i")).toHaveLength(4);
  });

  it("marks the review step orange only with needsYou", () => {
    const { container, rerender } = render(<Track stage="review" />);
    expect([...container.querySelectorAll("i")].flatMap((step) => classes(step)).filter((name) => name.includes("need"))).toEqual([]);
    rerender(<Track stage="review" needsYou />);
    expect(classes(container.querySelector('[data-step="Review"]'))).toContain("bg-need");
  });

  it("fills every step when done", () => {
    const { container } = render(<Track stage="done" />);
    for (const step of container.querySelectorAll("i")) expect(classes(step)).toContain("bg-done");
  });
});

describe("Count", () => {
  it("names what it counts, and shows only when something needs the viewer", () => {
    const { rerender, container } = render(<Count value={3} label="3 need you" needsYou />);
    expect(screen.getByText("3 need you")).toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent("3");
    rerender(<Count value={3} label="3 need you" needsYou={false} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<Count value={0} label="none" needsYou />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a count read from one page with more after it as that many and a plus", () => {
    const { container } = render(<Count value={50} label="50 or more unread" needsYou more />);
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^50\+$/);
    expect(screen.getByText("50 or more unread")).toBeInTheDocument();
  });
});
