import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Avatar, BrandLockup, BrandMark, CommandLine, Kbd, Toast } from "./bits";
import { LOCKUP_VIEWBOX, MARK_DOT, MARK_PATH, WORDMARK_PATH } from "./brand-paths";
import { Popover, PopoverClose } from "./popover";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Avatar", () => {
  it("names a person, and says an agent is one, square and mono", () => {
    render(
      <>
        <Avatar name="Sam Rivera" initials="SR" />
        <Avatar name="Coding Agent" initials="CA" agent />
      </>,
    );
    expect(screen.getByRole("img", { name: "Sam Rivera" })).toHaveClass("rounded-full");
    expect(screen.getByRole("img", { name: "Coding Agent (agent)" })).toHaveClass("rounded-lg", "font-mono");
  });

  it("is hidden when the name is already written beside it", () => {
    const { container } = render(<Avatar name="Sam Rivera" initials="SR" decorative />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });
});

describe("Brand", () => {
  it("is the approved vector, byte for byte, with only its fill left to the theme", () => {
    // podster.dev/podster-logo-lockup.svg, rebuilt from the paths the components draw (issue 844).
    const source =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${LOCKUP_VIEWBOX}" role="img" aria-labelledby="title"><title id="title">Podster</title><g fill="#c2410c">\n` +
      `  <path fill-rule="evenodd" d="${MARK_PATH}"/>\n  <circle cx="${MARK_DOT.cx}" cy="${MARK_DOT.cy}" r="${MARK_DOT.r}"/>\n<path d="${WORDMARK_PATH}"/></g></svg>\n`;
    expect(createHash("sha256").update(source).digest("hex")).toBe("4d7d83ff69f70c74f2536b9955a04c9552d7478ddf40709f80e4f688361bfa7b");
  });

  it("draws the lockup decorative in the brand colour and keeps the name Podster", () => {
    const { container } = render(<BrandLockup className="h-10" />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("viewBox", "0 0 239 128");
    expect(svg).toHaveClass("text-brand", "fill-current", "h-10");
    expect(svg?.querySelectorAll("path")).toHaveLength(2);
    expect(screen.getByText("Podster")).toHaveClass("sr-only");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("draws the icon-only mark decorative, without the wordmark", () => {
    const { container } = render(<BrandMark />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("viewBox", "0 0 128 128");
    expect(svg).toHaveClass("text-brand");
    expect(svg?.querySelectorAll("path")).toHaveLength(1);
    expect(container).not.toHaveTextContent("Podster");
  });
});

describe("Kbd", () => {
  it("is a kbd element", () => {
    render(<Kbd>⌘K</Kbd>);
    expect(screen.getByText("⌘K").tagName).toBe("KBD");
  });
});

describe("CommandLine", () => {
  it("shows the command as code, copies it from the keyboard and says so politely", async () => {
    // user-event puts its own clipboard on navigator, so the spy goes on after it.
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    render(<CommandLine command="npx podster pair 1234" label="the pairing command" />);
    expect(screen.getByText("npx podster pair 1234").tagName).toBe("CODE");
    screen.getByRole("button", { name: "Copy the pairing command" }).focus();
    await user.keyboard("{Enter}");
    expect(writeText).toHaveBeenCalledWith("npx podster pair 1234");
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
  });

  it("says when it couldn't copy", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    render(<CommandLine command="npx podster pair 1234" label="the pairing command" />);
    await user.click(screen.getByRole("button", { name: "Copy the pairing command" }));
    expect(screen.getByRole("status")).toHaveTextContent("Couldn't copy");
  });
});

describe("Toast", () => {
  it("is a polite live region that's there before the message, and clears itself", () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    const { rerender } = render(<Toast message={null} onDone={onDone} />);
    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toBeEmptyDOMElement();
    rerender(<Toast message="Saved" onDone={onDone} ms={4000} />);
    expect(screen.getByRole("status")).toBe(region);
    expect(region).toHaveTextContent("Saved");
    act(() => vi.advanceTimersByTime(4000));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe("Popover", () => {
  function Review() {
    return (
      <Popover label="Finish your review" trigger={<button type="button">Review</button>}>
        <p>Two of four checked.</p>
        <PopoverClose asChild>
          <button type="button">Done</button>
        </PopoverClose>
      </Popover>
    );
  }

  it("opens from its trigger as a named dialog, and Esc closes it and returns focus", async () => {
    render(<Review />);
    const trigger = screen.getByRole("button", { name: "Review" });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Finish your review" })).toHaveTextContent("Two of four checked.");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("closes from a button inside it, with focus back on the trigger", async () => {
    render(<Review />);
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Review" })).toHaveFocus();
  });
});
