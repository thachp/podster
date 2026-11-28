import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./button";

const orange = (element: HTMLElement) => element.className.split(/\s+/).filter((name) => /(?:^|:)(?:bg|border|ring|text)-need\b/.test(name));

describe("Button", () => {
  it("is a button named by its text, ink by default, and runs on Enter and Space", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveAttribute("data-kind", "ink");
    button.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("draws need in orange only when the server says the decision is the viewer's", () => {
    const { rerender } = render(
      <Button kind="need" needsYou>
        Approve
      </Button>,
    );
    expect(screen.getByRole("button", { name: "Approve" })).toHaveAttribute("data-kind", "need");
    expect(orange(screen.getByRole("button", { name: "Approve" }))).not.toEqual([]);
    rerender(
      <Button kind="need" needsYou={false}>
        Approve
      </Button>,
    );
    expect(screen.getByRole("button", { name: "Approve" })).toHaveAttribute("data-kind", "plain");
    expect(orange(screen.getByRole("button", { name: "Approve" }))).toEqual([]);
  });

  it("keeps orange out of every other kind, and draws danger as an outline with orange text", () => {
    for (const kind of ["ink", "plain", "ghost"] as const) {
      const { unmount } = render(<Button kind={kind}>Go</Button>);
      expect(orange(screen.getByRole("button", { name: "Go" })), kind).toEqual([]);
      unmount();
    }
    render(<Button kind="danger">Remove</Button>);
    const danger = screen.getByRole("button", { name: "Remove" }).className.split(/\s+/);
    expect(danger).toEqual(expect.arrayContaining(["border", "bg-surface", "text-destructive"]));
    expect(danger.filter((name) => /^(?:bg|border)-(?:need|destructive)$/.test(name))).toEqual([]);
  });

  it("can't be pressed when disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button kind="plain" disabled onClick={onClick}>
        Merge
      </Button>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Merge" }));
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Merge" })).toBeDisabled();
  });

  it("can be a link that looks like a button", () => {
    render(
      <Button kind="plain" asChild>
        <a href="/w/ws_1/tasks">Open the Board</a>
      </Button>,
    );
    expect(screen.getByRole("link", { name: "Open the Board" })).toHaveAttribute("data-kind", "plain");
  });
});
