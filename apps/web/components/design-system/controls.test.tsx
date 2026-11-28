import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ButtonGroup, ShowFilter, UnderlineLinks, UnderlineTabs, ViewSwitch } from "./controls";

describe("ButtonGroup", () => {
  function Scope({ onChange = () => {} }: { onChange?: (value: string) => void }) {
    const [value, setValue] = useState<"room" | "all">("room");
    return (
      <ButtonGroup
        label="Show decisions from"
        items={[
          { value: "room", label: "This workroom" },
          { value: "all", label: "All workrooms" },
        ]}
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it("is a named group of toggle buttons, with the chosen one pressed", () => {
    render(<Scope />);
    expect(screen.getByRole("group", { name: "Show decisions from" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "This workroom" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "All workrooms" })).toHaveAttribute("aria-pressed", "false");
  });

  it("picks a value from the keyboard, each button its own tab stop", async () => {
    const onChange = vi.fn();
    render(<Scope onChange={onChange} />);
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "This workroom" })).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("all");
    expect(screen.getByRole("button", { name: "All workrooms" })).toHaveAttribute("aria-pressed", "true");
    // Pressing the chosen one again changes nothing.
    await userEvent.keyboard(" ");
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("ViewSwitch", () => {
  it("names each icon button by its layout and presses the current one", async () => {
    const onChange = vi.fn();
    render(
      <ViewSwitch
        label="Board view"
        items={[
          { value: "board", label: "Board", icon: <svg /> },
          { value: "list", label: "List", icon: <svg /> },
        ]}
        value="board"
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("group", { name: "Board view" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Board" })).toHaveAttribute("aria-pressed", "true");
    screen.getByRole("button", { name: "List" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("list");
    expect(screen.getByRole("button", { name: "List" }).querySelector("[aria-hidden]")).toBeInTheDocument();
  });
});

describe("UnderlineTabs", () => {
  function Inbox() {
    const [value, setValue] = useState<"all" | "waiting" | "handled">("all");
    return (
      <UnderlineTabs
        label="Inbox"
        items={[
          { value: "all", label: "All", count: 4 },
          { value: "waiting", label: "Waiting" },
          { value: "handled", label: "Handled" },
        ]}
        value={value}
        onChange={setValue}
      >
        <p>Showing {value}</p>
      </UnderlineTabs>
    );
  }

  it("is a tablist with one selected tab, which names its panel", () => {
    render(<Inbox />);
    expect(screen.getByRole("tablist", { name: "Inbox" })).toBeInTheDocument();
    const all = screen.getByRole("tab", { name: "All 4" });
    expect(all).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "All 4" })).toHaveTextContent("Showing all");
    expect(all).toHaveAttribute("aria-controls", screen.getByRole("tabpanel").id);
  });

  it("moves with the arrow keys, Home and End, and keeps one tab stop", async () => {
    render(<Inbox />);
    await userEvent.tab();
    expect(screen.getByRole("tab", { name: "All 4" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Waiting" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Waiting" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Showing waiting");
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Handled" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "All 4" })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Handled" })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("tab", { name: "All 4" })).toHaveFocus();
    expect(screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0)).toHaveLength(1);
    // Tab leaves the tablist for the panel.
    await userEvent.tab();
    expect(screen.getByRole("tabpanel")).toHaveFocus();
  });
});

describe("UnderlineLinks", () => {
  it("is a named navigation whose current page says so", () => {
    render(
      <UnderlineLinks
        label="Settings"
        items={[
          { href: "/settings/profile", label: "Profile", current: true },
          { href: "/settings/organization", label: "Organization", current: false },
        ]}
      />,
    );
    expect(screen.getByRole("navigation", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Organization" })).not.toHaveAttribute("aria-current");
  });
});

describe("ShowFilter", () => {
  it("is a native select named Show, and narrows by the chosen value", async () => {
    const onChange = vi.fn();
    render(
      <ShowFilter
        items={[
          { value: "everything", label: "Everything" },
          { value: "releases", label: "Releases" },
        ]}
        value="everything"
        onChange={onChange}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Show" });
    expect(select).toHaveValue("everything");
    await userEvent.selectOptions(select, "Releases");
    expect(onChange).toHaveBeenCalledWith("releases");
  });
});
