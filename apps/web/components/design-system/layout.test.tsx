import { render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { DecisionCard } from "./decision-card";
import { ConfirmNote, EmptyState, Notice, PageHeader, Panel, QuietList, QuietRow, Row, SettingsList, SettingsRow } from "./layout";
import { SheetColumns } from "./sheet-columns";

const classes = (element: Element) => (element.getAttribute("class") ?? "").split(/\s+/);
const needClasses = (element: Element) => [element, ...element.querySelectorAll("*")].flatMap(classes).filter((name) => /-need\b|-need-/.test(name));

describe("Panel and Row", () => {
  it("names the panel as a region when it has a label, and drops the last row's divider", () => {
    render(
      <Panel label="Releases">
        <Row>First</Row>
        <Row>Last</Row>
      </Panel>,
    );
    const panel = screen.getByRole("region", { name: "Releases" });
    expect(within(panel).getByText("Last")).toHaveClass("last:border-b-0");
  });
});

describe("ConfirmNote", () => {
  it("is named by its label, and orange only when the caller says the viewer can act on it", () => {
    const { rerender } = render(<ConfirmNote label="Full" role="status">Words</ConfirmNote>);
    expect(needClasses(screen.getByRole("status", { name: "Full" }))).toEqual([]);
    rerender(<ConfirmNote label="Full" role="status" needsYou>Words</ConfirmNote>);
    expect(needClasses(screen.getByRole("status", { name: "Full" }))).toEqual(["border-need-line"]);
  });
});

describe("SettingsRow", () => {
  it("is a section named by its label and described by its description, with the control after both", () => {
    render(
      <SettingsList>
        <SettingsRow label="Name" description="From how you signed in.">
          <p>Ada Owner</p>
        </SettingsRow>
      </SettingsList>,
    );
    const row = screen.getByRole("region", { name: "Name" });
    expect(row).toHaveAccessibleDescription("From how you signed in.");
    expect(screen.getByRole("heading", { name: "Name", level: 2 })).toBeInTheDocument();
    // Reading order, which is the one-column order below 900 px: label, description, control.
    expect(row.textContent).toBe("NameFrom how you signed in.Ada Owner");
    expect(classes(row)).toEqual(expect.arrayContaining(["grid-cols-1", "min-[900px]:grid-cols-[240px_minmax(0,1fr)]"]));
  });

  it("has no description when none is given", () => {
    render(
      <SettingsRow label="Email">
        <p>ada@example.test</p>
      </SettingsRow>,
    );
    expect(screen.getByRole("region", { name: "Email" })).not.toHaveAttribute("aria-describedby");
  });
});

describe("PageHeader", () => {
  it("has the page's one h1, its description and its action and view slots", () => {
    render(<PageHeader title="Board" description="What's planned and being built." actions={<button type="button">New task</button>} view={<button type="button">List</button>} />);
    expect(screen.getByRole("heading", { level: 1, name: "Board" })).toBeInTheDocument();
    expect(screen.getByText("What's planned and being built.")).toBeInTheDocument();
    const buttons = screen.getAllByRole("button").map((button) => button.textContent);
    expect(buttons).toEqual(["List", "New task"]);
  });
});

describe("EmptyState and QuietList", () => {
  it("says what belongs here and offers the next action", () => {
    render(<EmptyState action={<a href="/workrooms/new">Start one</a>}>No workrooms here yet.</EmptyState>);
    expect(screen.getByText("No workrooms here yet.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start one" })).toBeInTheDocument();
  });

  it("is a named list of sentences", () => {
    render(
      <QuietList label="Moving without you">
        <QuietRow end="2h ago">
          <b>Coding Agent</b> started #18
        </QuietRow>
      </QuietList>,
    );
    const list = screen.getByRole("list", { name: "Moving without you" });
    expect(within(list).getByRole("listitem")).toHaveTextContent("Coding Agent started #182h ago");
  });
});

describe("Notice", () => {
  it("keeps the role, ref and element it's given, and is never orange", () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <Notice as="div" tone="error" role="alert" ref={ref} tabIndex={-1}>
        Couldn't save.
      </Notice>,
    );
    const alert = screen.getByRole("alert");
    expect(alert.tagName).toBe("DIV");
    expect(ref.current).toBe(alert);
    expect(alert).toHaveAttribute("data-tone", "error");
    for (const tone of ["warning", "error", "success", "info"] as const) {
      const { container, unmount } = render(<Notice tone={tone}>Words</Notice>);
      expect(needClasses(container), tone).toEqual([]);
      expect(classes(container.firstElementChild!), tone).toContain("bg-sunk");
      unmount();
    }
  });

  it("is a paragraph by default and a block when it's a span", () => {
    render(
      <>
        <Notice tone="info">Para</Notice>
        <Notice as="span" tone="warning" compact>
          Inline
        </Notice>
      </>,
    );
    expect(screen.getByText("Para").tagName).toBe("P");
    expect(screen.getByText("Inline")).toHaveClass("block", "p-2");
  });
});

describe("DecisionCard", () => {
  it("is an article named by its title and described by its kind", () => {
    render(<DecisionCard needsYou kind="Ready for your review" title="Add a signup form" actions={<button type="button">Review it</button>} />);
    const card = screen.getByRole("article", { name: "Add a signup form" });
    expect(card).toHaveAccessibleDescription("Ready for your review");
    expect(within(card).getByRole("heading", { level: 3, name: "Add a signup form" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Review it" })).toBeInTheDocument();
  });

  it("is orange only when the server says the decision is the viewer's", () => {
    const { container, rerender } = render(<DecisionCard needsYou kind="Release approval" title="Build 42" />);
    expect(needClasses(container)).not.toEqual([]);
    rerender(<DecisionCard needsYou={false} kind="Release approval" title="Build 42" />);
    expect(needClasses(container)).toEqual([]);
  });

  it("shows agent-written titles as text, never markup", () => {
    render(<DecisionCard needsYou={false} kind="Flagged" title="<b>bold</b> [link](https://example.test)" />);
    const heading = screen.getByRole("heading", { level: 3 });
    expect(heading).toHaveTextContent("<b>bold</b> [link](https://example.test)");
    expect(heading.querySelector("b, a")).toBeNull();
  });
});

describe("SheetColumns", () => {
  it("puts the properties in a named complementary region, first in one column", () => {
    render(<SheetColumns properties={<p>Stage</p>}>{<p>What you asked for</p>}</SheetColumns>);
    const aside = screen.getByRole("complementary", { name: "Properties" });
    expect(aside).toHaveTextContent("Stage");
    expect(classes(aside)).toEqual(expect.arrayContaining(["order-first", "min-[900px]:order-none"]));
  });
});
