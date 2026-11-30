import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { EnvSection } from "./env-section";
import { appEnvRead, ENV_HIDDEN, ENV_OFF, explainEnvRefusal, nameProblem, valueProblem, type AppEnv } from "./env-model";

// Ship · Settings' environment section (DEMO-TO-WEB.md slice 7; decision 277, stage 1): plain variables only. The owner
// and admins edit; people in the room read; the room answers everyone else nothing.

const env = (over: Partial<AppEnv> = {}): AppEnv => ({
  version: 3,
  variables: [
    { name: "SHOP_TIMEZONE", kind: "plain", value: "America/New_York", preview: { mode: "same" }, set_by: "per_o", updated_at: Date.UTC(2026, 10, 28) },
    { name: "SUPPORT_EMAIL", kind: "plain", value: "help@bakery.example", preview: { mode: "different", value: "test@bakery.example" }, set_by: "per_o", updated_at: Date.UTC(2026, 10, 29) },
  ],
  ...over,
});

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };
beforeEach(() => {
  setUrl("/w/ws_1/ship?section=settings");
  sent.length = 0;
  reply = { status: 200, body: env() };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (manages: boolean, read = { kind: "read" as const, env: env() }) => render(<EnvSection roomId="ws_1" read={read} manages={manages} />);

describe("the environment section", () => {
  it("lists each variable's name, kind, live value and what previews get", () => {
    show(false);
    const list = screen.getByRole("list", { name: "Environment variables" });
    expect(list).toHaveTextContent("SHOP_TIMEZONE");
    expect(list).toHaveTextContent("America/New_York");
    expect(list).toHaveTextContent("Previews: same value");
    expect(list).toHaveTextContent("Previews: test@bakery.example");
    expect(screen.getByText(/Changes reach the live site with the next release/)).toBeInTheDocument();
  });

  it("is read-only for a member: no add, edit or remove", () => {
    show(false);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Only this workroom's owner and admins change them/)).toBeInTheDocument();
  });

  it("adds a variable for the owner with the version read, and a preview value of its own", async () => {
    const user = userEvent.setup();
    show(true);
    await user.click(screen.getByRole("button", { name: "Add a variable" }));
    const form = screen.getByRole("form", { name: "Add a variable" });
    await user.type(within(form).getByLabelText("Name"), "api_base");
    await user.type(within(form).getByLabelText("Value on the live site"), "https://api.example");
    await user.click(within(form).getByRole("button", { name: "A different value" }));
    await user.type(within(form).getByLabelText("Value in previews"), "https://test.example");
    await user.click(within(form).getByRole("button", { name: "Add variable" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/app-env/API_BASE", body: { kind: "plain", value: "https://api.example", preview: { mode: "different", value: "https://test.example" }, expected_version: 3 } });
  });

  it("catches a reserved name before anything is sent", async () => {
    const user = userEvent.setup();
    show(true);
    await user.click(screen.getByRole("button", { name: "Add a variable" }));
    const form = screen.getByRole("form", { name: "Add a variable" });
    await user.type(within(form).getByLabelText("Name"), "store");
    await user.click(within(form).getByRole("button", { name: "Add variable" }));
    expect(await within(form).findByText(/Podster keeps this name for itself/)).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("edits a variable by its name, and removes one after confirming, each with the version read", async () => {
    const user = userEvent.setup();
    show(true);
    await user.click(screen.getByRole("button", { name: "Edit SHOP_TIMEZONE" }));
    const form = screen.getByRole("form", { name: "Edit SHOP_TIMEZONE" });
    expect(within(form).getByLabelText("Name")).toHaveAttribute("readonly");
    const value = within(form).getByLabelText("Value on the live site");
    await user.clear(value);
    await user.type(value, "UTC");
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/app-env/SHOP_TIMEZONE", body: { kind: "plain", value: "UTC", expected_version: 3 } });
    await user.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove the variable" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ method: "DELETE", url: "/api/v1/workspaces/ws_1/app-env/SHOP_TIMEZONE", body: { expected_version: 3 } });
  });

  it("lists an added, edited and removed variable from the command's answer, without waiting for the page to refresh", async () => {
    // Staging, 2026-11-30: "Added." above "This app has no variables." until a reload. The test router's refresh never
    // lands, so the page's read stays where it was: only each command's answer can move the list.
    const user = userEvent.setup();
    const added = { name: "API_BASE", kind: "plain" as const, value: "https://api.example", preview: { mode: "same" as const }, set_by: "per_o", updated_at: Date.UTC(2026, 10, 30) };
    const view = render(<EnvSection roomId="ws_1" read={{ kind: "read", env: { version: 0, variables: [] } }} manages />);
    expect(screen.getByText("This app has no variables.")).toBeInTheDocument();
    const list = () => screen.getByRole("list", { name: "Environment variables" });

    reply = { status: 200, body: { version: 1, variables: [added] } };
    await user.click(screen.getByRole("button", { name: "Add a variable" }));
    const addForm = screen.getByRole("form", { name: "Add a variable" });
    await user.type(within(addForm).getByLabelText("Name"), "API_BASE");
    await user.type(within(addForm).getByLabelText("Value on the live site"), "https://api.example");
    await user.click(within(addForm).getByRole("button", { name: "Add variable" }));
    expect(await screen.findByText(/^Added\./)).toBeInTheDocument();
    expect(screen.queryByText("This app has no variables.")).toBeNull();
    expect(list()).toHaveTextContent("API_BASE");
    expect(list()).toHaveTextContent("https://api.example");
    expect(list()).toHaveTextContent("Previews: same value");
    expect(sent[0].body).toMatchObject({ expected_version: 0 });

    reply = { status: 200, body: { version: 2, variables: [{ ...added, value: "https://v2.example" }] } };
    await user.click(screen.getByRole("button", { name: "Edit API_BASE" }));
    const editForm = screen.getByRole("form", { name: "Edit API_BASE" });
    const value = within(editForm).getByLabelText("Value on the live site");
    await user.clear(value);
    await user.type(value, "https://v2.example");
    await user.click(within(editForm).getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Saved\./)).toBeInTheDocument();
    expect(list()).toHaveTextContent("https://v2.example");
    expect(list()).not.toHaveTextContent("https://api.example");
    // The edit goes at the version the add answered, not the stale read's, so it isn't refused as a conflict.
    expect(sent[1].body).toMatchObject({ expected_version: 1 });

    reply = { status: 200, body: { version: 3, variables: [] } };
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove the variable" }));
    expect(await screen.findByText(/^Removed\./)).toBeInTheDocument();
    expect(screen.getByText("This app has no variables.")).toBeInTheDocument();
    expect(list()).not.toHaveTextContent("API_BASE");
    expect(sent[2]).toEqual({ method: "DELETE", url: "/api/v1/workspaces/ws_1/app-env/API_BASE", body: { expected_version: 2 } });

    // A refresh that lands later at the same version or past it is what shows, and an older read never comes back over it.
    view.rerender(<EnvSection roomId="ws_1" read={{ kind: "read", env: { version: 1, variables: [added] } }} manages />);
    expect(screen.getByText("This app has no variables.")).toBeInTheDocument();
    view.rerender(<EnvSection roomId="ws_1" read={{ kind: "read", env: { version: 4, variables: [{ ...added, name: "TZ", value: "UTC" }] } }} manages />);
    expect(list()).toHaveTextContent("TZ");
    expect(screen.queryByText("This app has no variables.")).toBeNull();

    // The next change goes at the version the read that landed holds.
    reply = { status: 200, body: { version: 5, variables: [] } };
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove the variable" }));
    await waitFor(() => expect(sent).toHaveLength(4));
    expect(sent[3]).toEqual({ method: "DELETE", url: "/api/v1/workspaces/ws_1/app-env/TZ", body: { expected_version: 4 } });
    expect(await screen.findByText("This app has no variables.")).toBeInTheDocument();
  });

  it("keeps an answered list through a conflict and a refusal after it, and says each", async () => {
    const user = userEvent.setup();
    const added = { name: "API_BASE", kind: "plain" as const, value: "https://api.example", preview: { mode: "same" as const }, set_by: "per_o", updated_at: Date.UTC(2026, 10, 30) };
    render(<EnvSection roomId="ws_1" read={{ kind: "read", env: { version: 0, variables: [] } }} manages />);
    const list = () => screen.getByRole("list", { name: "Environment variables" });

    reply = { status: 200, body: { version: 1, variables: [added] } };
    await user.click(screen.getByRole("button", { name: "Add a variable" }));
    const addForm = screen.getByRole("form", { name: "Add a variable" });
    await user.type(within(addForm).getByLabelText("Name"), "API_BASE");
    await user.type(within(addForm).getByLabelText("Value on the live site"), "https://api.example");
    await user.click(within(addForm).getByRole("button", { name: "Add variable" }));
    expect(await screen.findByText(/^Added\./)).toBeInTheDocument();

    reply = { status: 409, body: { error: { code: "version_conflict", message: "version_conflict" } } };
    await user.click(screen.getByRole("button", { name: "Edit API_BASE" }));
    const editForm = screen.getByRole("form", { name: "Edit API_BASE" });
    await user.clear(within(editForm).getByLabelText("Value on the live site"));
    await user.type(within(editForm).getByLabelText("Value on the live site"), "https://v2.example");
    await user.click(within(editForm).getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Someone changed the variables while you were working/)).toBeInTheDocument();
    expect(sent[1].body).toMatchObject({ expected_version: 1 });
    await user.click(within(screen.getByRole("form", { name: "Edit API_BASE" })).getByRole("button", { name: "Cancel" }));
    expect(list()).toHaveTextContent("API_BASE");
    expect(list()).toHaveTextContent("https://api.example");
    expect(screen.queryByText("This app has no variables.")).toBeNull();

    reply = { status: 429, body: { error: { code: "env_rate_limited", message: "env_rate_limited" } } };
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove the variable" }));
    expect(await screen.findByText(/60 times in the last hour/)).toBeInTheDocument();
    expect(sent[2]).toEqual({ method: "DELETE", url: "/api/v1/workspaces/ws_1/app-env/API_BASE", body: { expected_version: 1 } });
    expect(list()).toHaveTextContent("API_BASE");
    expect(screen.queryByText("This app has no variables.")).toBeNull();
  });

  it("says a refusal in words, changing nothing", async () => {
    const user = userEvent.setup();
    reply = { status: 429, body: { error: { code: "env_rate_limited", message: "env_rate_limited" } } };
    show(true);
    await user.click(screen.getByRole("button", { name: "Add a variable" }));
    const form = screen.getByRole("form", { name: "Add a variable" });
    await user.type(within(form).getByLabelText("Name"), "TZ");
    await user.type(within(form).getByLabelText("Value on the live site"), "UTC");
    await user.click(within(form).getByRole("button", { name: "Add variable" }));
    expect(await screen.findByText(/60 times in the last hour/)).toBeInTheDocument();
  });

  it("says what is there for someone who sees nothing, while it's off, and on a failed read", () => {
    const { rerender } = render(<EnvSection roomId="ws_1" read={{ kind: "hidden" }} manages={false} />);
    expect(screen.getByText(ENV_HIDDEN)).toBeInTheDocument();
    rerender(<EnvSection roomId="ws_1" read={{ kind: "off" }} manages={false} />);
    expect(screen.getByText(ENV_OFF)).toBeInTheDocument();
  });

  it("names a variable an agent sees without a value without inventing one", () => {
    show(false, { kind: "read", env: env({ variables: [{ name: "TZ", kind: "plain", preview: { mode: "different" }, set_by: null, updated_at: 1 }] }) });
    expect(screen.getByRole("list", { name: "Environment variables" })).toHaveTextContent("Previews: a different value");
  });
});

describe("the environment model", () => {
  it("reads the answer for shape: off, hidden, failed or the set", () => {
    expect(appEnvRead(null)).toEqual({ kind: "off" });
    expect(appEnvRead({ ok: false, status: 404, code: "not_found" })).toEqual({ kind: "off" });
    expect(appEnvRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "hidden" });
    expect(appEnvRead({ ok: false, status: 500, code: "internal_error" })).toEqual({ kind: "failed" });
    expect(appEnvRead({ ok: true, data: env() })).toEqual({ kind: "read", env: env() });
    expect(appEnvRead({ ok: true, data: { version: 1, variables: [{ name: "tz", kind: "plain", preview: { mode: "same" }, set_by: null, updated_at: 1 }] } })).toEqual({ kind: "failed" });
    expect(appEnvRead({ ok: true, data: { version: 1, variables: [{ name: "TZ", kind: "secret", preview: { mode: "same" }, set_by: null, updated_at: 1 }] } })).toEqual({ kind: "failed" });
  });

  it("checks names and values as the room does", () => {
    expect(nameProblem("SHOP_TZ")).toBeNull();
    for (const bad of ["", "shop", "1A", "A-B"]) expect(nameProblem(bad), bad).toMatch(/capital letters|Give it a name/);
    for (const reserved of ["STORE", "ASSETS", "PODSTER_X", "CF_X", "CLOUDFLARE_X", "WORKERS_X"]) expect(nameProblem(reserved), reserved).toMatch(/keeps this name/);
    expect(valueProblem("x".repeat(4096))).toBeNull();
    expect(valueProblem("x".repeat(4097))).toMatch(/4 KB/);
    expect(valueProblem("é".repeat(2049))).toMatch(/4 KB/);
    for (const code of ["env_name_invalid", "env_name_reserved", "env_value_too_large", "env_limit", "env_rate_limited", "env_secrets_not_available", "not_allowed"]) expect(explainEnvRefusal(code, 409), code).toMatch(/Nothing changed\./);
  });
});
