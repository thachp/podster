import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RUNNER_PROVIDERS, runnerPairCommand, runnerProviders, runnerRunCommand } from "./model";

/**
 * The commands the screen hands a person are pinned to Runner's own CLI, read from its source: its npm name, the dist-tag
 * the pre-release workflow publishes under, and each subcommand's flags as its usage and its option reads name them. A
 * flag renamed in Runner fails here before a person pastes a command that no longer works.
 */
const runner = join(process.cwd(), "..", "runner");
const cli = readFileSync(join(runner, "src/node/cli.ts"), "utf8");
const pkg = JSON.parse(readFileSync(join(runner, "package.json"), "utf8")) as { name: string; bin: Record<string, string> };
const workflow = readFileSync(join(process.cwd(), "..", "..", ".github/workflows/runner-prerelease.yml"), "utf8");
const usage = cli.slice(cli.indexOf("const USAGE = `"), cli.indexOf("`;", cli.indexOf("const USAGE = `")));

/** The flags a subcommand's usage line names, and the options its code reads. */
function flagsOf(command: string) {
  const line = usage.split("\n").find((text) => new RegExp(`^\\s+${command}\\s`).test(text)) ?? "";
  return [...line.matchAll(/--([a-z][a-z-]*)/g)].map((match) => match[1]);
}
const reads = (flag: string) => cli.includes(`option(args, "${flag}")`);

/** `npx --ignore-scripts <package>@<tag> <command> --flag value …`, taken apart. */
function parse(command: string) {
  const [npx, ignore, spec, sub, ...rest] = command.split(" ");
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    expect(rest[i]).toMatch(/^--[a-z-]+$/);
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  const [name, tag] = spec.split("@");
  return { npx, ignore, name, tag, sub, flags };
}

describe("Runner's commands match its CLI", () => {
  it("pair: the package, its test tag, and only the flags pair takes", () => {
    const command = runnerPairCommand("https://gateway.example.test", "agt_1");
    expect(command).toBe("npx --ignore-scripts podster@test pair --gateway https://gateway.example.test --agent agt_1");
    const parsed = parse(command!);
    expect(parsed.npx).toBe("npx");
    expect(parsed.ignore).toBe("--ignore-scripts");
    expect(parsed.name).toBe(pkg.name);
    expect(Object.keys(pkg.bin)).toContain(pkg.name);
    expect(workflow).toContain(`--tag ${parsed.tag}`);
    expect(parsed.sub).toBe("pair");
    for (const flag of Object.keys(parsed.flags)) {
      expect(flagsOf("pair")).toContain(flag);
      expect(reads(flag)).toBe(true);
    }
    // The agent is the one flag pair can't do without.
    expect(cli).toContain('throw new Error("pair needs --agent")');
  });

  it("pair: staging's gateway is Runner's default, so the command leaves it out", () => {
    expect(cli).toMatch(/DEFAULT_GATEWAY/);
    const gateway = readFileSync(join(runner, "src/core/gateway.ts"), "utf8").match(/export const DEFAULT_GATEWAY = "([^"]+)"/)?.[1];
    expect(gateway).toBeDefined();
    expect(runnerPairCommand(gateway!, "agt_1")).toBe("npx --ignore-scripts podster@test pair --agent agt_1");
  });

  it("pair: never carries the code, which Runner reads from standard input", () => {
    expect(flagsOf("pair")).not.toContain("code");
    expect(reads("code")).toBe(false);
    expect(runnerPairCommand("https://gateway.example.test", "agt_1; rm -rf ~")).toBeNull();
  });

  it("run: takes the model key as a file, never as a value on the command line", () => {
    const parsed = parse(runnerRunCommand());
    expect(parsed.name).toBe(pkg.name);
    expect(parsed.sub).toBe("run");
    expect(Object.keys(parsed.flags)).toEqual(["provider-key-file"]);
    for (const flag of Object.keys(parsed.flags)) {
      expect(flagsOf("run")).toContain(flag);
      expect(reads(flag)).toBe(true);
    }
    expect(parsed.flags["provider-key-file"]).toMatch(/^~\/[A-Za-z0-9._-]+$/);
  });
});

describe("runnerProviders", () => {
  it("offers what the deployment names, in a fixed order, and drops anything else", () => {
    expect(runnerProviders("claude")).toEqual(["claude"]);
    expect(runnerProviders(" claude ,openai")).toEqual(["claude"]);
    expect(runnerProviders("")).toEqual([]);
  });

  it("never offers a provider Runner has no adapter for, whatever the deployment names", () => {
    expect(runnerProviders("codex,grok")).toEqual([]);
    expect(runnerProviders("grok, codex, claude")).toEqual(["claude"]);
  });

  it("lists Claude, Codex and Grok Build, and only Claude has a Runner adapter", () => {
    expect(Object.values(RUNNER_PROVIDERS).map((provider) => provider.label)).toEqual(["Claude", "Codex", "Grok Build"]);
    expect((Object.keys(RUNNER_PROVIDERS) as (keyof typeof RUNNER_PROVIDERS)[]).filter((id) => RUNNER_PROVIDERS[id].adapter)).toEqual(["claude"]);
  });

  it("matches Runner's own adapter list: Claude's is its default, and it has none for Codex or Grok Build", () => {
    // Read from Runner's source, so an adapter added there fails here and the screen is revisited rather than left saying "not available yet".
    const policy = readFileSync(join(runner, "src/core/policy.ts"), "utf8");
    const adapters = JSON.parse((policy.match(/export const ADAPTERS = (\[[^\]]*\]) as const;/)?.[1] ?? "null").replace(/'/g, '"')) as string[];
    expect(adapters).toEqual(["claude_agent_sdk", "openai_agents"]);
    expect(readFileSync(join(runner, "src/core/setup.ts"), "utf8")).toContain('adapter: "claude_agent_sdk"');
  });

  it("is Claude alone when the deployment says nothing, Runner's default adapter", () => {
    expect(runnerProviders(undefined)).toEqual(["claude"]);
  });
});
