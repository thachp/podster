import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import NotFound from "./not-found";

describe("the no-access page", () => {
  it("says the same thing for a room that's private or absent, naming neither", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You can't open this page");
    expect(screen.getByText(/It may not exist, or you may not have access to it\. We don't say which/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to your workrooms" })).toHaveAttribute("href", "/workrooms");
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });
});
