import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { useCommands } from "./commands";
import { TeamActions, type TeamAction } from "./team-actions";

/** Two submenu items and one plain item, as Team draws them (issue 887). */
function Actions() {
  const commands = useCommands(1);
  const form = () => <p>A form</p>;
  const actions: TeamAction[] = [
    { id: "agent-other", group: "Invite agent", label: "From another organization", title: "Invite an agent", commands, form },
    { id: "person-other", group: "Invite person", label: "From another organization", title: "Invite a person", commands, form },
    { id: "opening", label: "Add an opening", title: "Add an opening", commands, form },
  ];
  return <TeamActions actions={actions} />;
}

const actionsButton = () => screen.getByRole("button", { name: "Actions" });

async function openInvitePerson() {
  await userEvent.click(actionsButton());
  await userEvent.click(await screen.findByRole("menuitem", { name: "Invite person" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "From another organization" }));
  return screen.findByRole("dialog", { name: "Invite a person" });
}

const CLOSES = [
  ["its Close button", (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "Close" }))],
  ["Escape", (dialog: HTMLElement) => fireEvent.keyDown(dialog, { key: "Escape" })],
] as const;

describe("Team's action menu after one of its dialogs closes", () => {
  for (const [how, close] of CLOSES) {
    it(`gives focus back to Actions when closed with ${how}`, async () => {
      render(<Actions />);
      close(await openInvitePerson());
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(actionsButton()).toHaveFocus());
    });

    // Staging run 9 of the 887 check: Actions opened again at once, before Radix gave focus back to it on its timer, and that
    // late focus on the button closed the open menu, as a non-modal menu does when focus moves outside it.
    it(`keeps the menu open when Actions opens again right after closing with ${how}`, async () => {
      render(<Actions />);
      const dialog = await openInvitePerson();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        close(dialog);
        expect(screen.queryByRole("dialog")).toBeNull();
        fireEvent.keyDown(actionsButton(), { key: "Enter" });
        expect(screen.getByRole("menu")).toBeInTheDocument();
        act(() => vi.runOnlyPendingTimers());
      } finally {
        vi.useRealTimers();
      }
      const menu = screen.getByRole("menu");
      expect(menu.contains(document.activeElement)).toBe(true);
      await userEvent.click(within(menu).getByRole("menuitem", { name: "Invite agent" }));
      await userEvent.click(await screen.findByRole("menuitem", { name: "From another organization" }));
      expect(await screen.findByRole("dialog", { name: "Invite an agent" })).toBeInTheDocument();
    });
  }
});
