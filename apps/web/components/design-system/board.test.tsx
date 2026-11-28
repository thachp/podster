import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BoardCard, BoardColumn } from "./board";

const column = (needsYou?: boolean) =>
  render(
    <BoardColumn label="Your review" count="2" meaning="neutral" needsYou={needsYou}>
      <ul>
        <BoardCard needsYou={needsYou}>A card</BoardCard>
      </ul>
    </BoardColumn>,
  );

describe("BoardColumn and BoardCard", () => {
  it("name the column by its heading, with the count", () => {
    column();
    expect(screen.getByRole("heading", { level: 2, name: "Your review 2" })).toBeInTheDocument();
    expect(within(screen.getByRole("list")).getByRole("listitem")).toHaveTextContent("A card");
  });

  it("are quiet unless the caller passes the server's answer", () => {
    const { container } = column();
    expect(container.querySelector("[data-needs-you]")).toBeNull();
    expect(container.querySelector("[data-meaning='needs-you']")).toBeNull();
  });

  it("say in words, not only in orange, that the column waits on the viewer", () => {
    const { container } = column(true);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Your review 2, waiting on you");
    expect(container.querySelector("section")).toHaveAttribute("data-needs-you", "true");
    expect(screen.getByRole("listitem")).toHaveAttribute("data-needs-you", "true");
    expect(container.querySelector("[data-meaning='needs-you']")).not.toBeNull();
  });
});
