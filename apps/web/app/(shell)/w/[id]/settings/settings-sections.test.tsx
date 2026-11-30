import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { currentUrl, routerCalls, setUrl } from "@/test/next-navigation";
import { settingsHref, settingsSectionOf } from "./settings-model";
import { SettingsSections } from "./settings-sections";

describe("Settings' button group", () => {
  beforeEach(() => {
    setUrl("/w/ws_1/settings");
    routerCalls.push = 0;
  });

  it("goes to the section picked, holding it in ?section=, and General as no parameter", async () => {
    const { rerender } = render(
      <SettingsSections section="general" description="How this workroom works.">
        <p>General body</p>
      </SettingsSections>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Code and releases" }));
    expect(currentUrl()).toBe("/w/ws_1/settings?section=code");
    // The server renders the section asked for, and the page comes back with it.
    rerender(
      <SettingsSections section="code" description="How this workroom works.">
        <p>Code body</p>
      </SettingsSections>,
    );
    expect(screen.getByRole("button", { name: "Code and releases" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "Code and releases" })).toHaveTextContent("Code body");
    await userEvent.click(screen.getByRole("button", { name: "General" }));
    expect(currentUrl()).toBe("/w/ws_1/settings");
    expect(routerCalls.push).toBe(2);
  });

  it("does nothing when the pressed section is picked again", async () => {
    render(
      <SettingsSections section="rules" description="How this workroom works.">
        <p>Rules body</p>
      </SettingsSections>,
    );
    expect(screen.getByRole("button", { name: "Rules" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Rules" }));
    expect(routerCalls.push).toBe(0);
  });
});

describe("Settings' sections in the URL", () => {
  it("reads only the known sections, and links General without a parameter", () => {
    expect([undefined, "general", "rules", "code", "nope", ["code"]].map((value) => settingsSectionOf(value))).toEqual(["general", "general", "rules", "code", "general", "general"]);
    expect(settingsHref("ws_1")).toBe("/w/ws_1/settings");
    expect(settingsHref("ws_1", "rules")).toBe("/w/ws_1/settings?section=rules");
  });
});
