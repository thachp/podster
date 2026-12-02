import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { isClientSource } from "./client-boundary";
import { earlyInputProblems, elementSpan } from "./early-input-lint";

const root = process.cwd();
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));
const CLIENT_SOURCES = ["app", "components"]
  .flatMap((dir) => files(join(root, dir)))
  .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
  .map((file) => ({ path: relative(root, file).split(sep).join("/"), text: readFileSync(file, "utf8") }))
  .filter(({ text }) => isClientSource(text));

const client = (body: string) => `"use client";\nimport { useEarlyInput } from "@/hooks/use-early-input";\n${body}`;
const problems = (body: string) => earlyInputProblems("x.tsx", client(body));

describe("the early-input guard", () => {
  it("finds no client form with fields that loses what's typed before the page is ready", () => {
    expect(CLIENT_SOURCES.flatMap(({ path, text }) => earlyInputProblems(path, text))).toEqual([]);
  });

  it("scans the app's client forms, hooked and marked", () => {
    const withForms = CLIENT_SOURCES.filter(({ text }) => text.includes("<form"));
    expect(withForms.length).toBeGreaterThan(30);
    for (const path of ["app/(shell)/organizations/new/create-organization.tsx", "app/(shell)/w/[id]/team/team-screen.tsx", "app/(shell)/w/[id]/tasks/new-task.tsx"]) expect(withForms.some((source) => source.path === path), path).toBe(true);
  });

  it("reports a form whose controlled field doesn't use the hook, with its line", () => {
    const found = problems(`export function F() {\n  return (\n    <form onSubmit={(e) => e.preventDefault()}>\n      <Input value={v} onChange={(e) => set(e.target.value)} />\n    </form>\n  );\n}`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^x\.tsx:5: a <form> with fields that doesn't use useEarlyInput/);
  });

  it.each([
    ["an input", '<input id="a" />'],
    ["a textarea", "<textarea value={v} />"],
    ["a select", "<select value={v}><option>a</option></select>"],
    ["the Input wrapper", "<Input id='a' />"],
    ["a Markdown field", "<MarkdownField id='a' value={v} onChange={set} />"],
  ])("counts %s as a field", (_, field) => {
    expect(problems(`const f = <form>\n  <div>${field}</div>\n</form>;`)).toHaveLength(1);
  });

  it("leaves alone a form with only buttons or hidden inputs, and names that only start like a control", () => {
    expect(problems('const f = <form><input type="hidden" name="a" value={v} /><Button type="submit">Go</Button></form>;')).toEqual([]);
    expect(problems("const f = <form><InputGroup /><Selector /><inputs /></form>;")).toEqual([]);
  });

  it("passes a form with the hook's ref on it, around it or inside it, whatever the ref is called", () => {
    expect(problems("const early = useEarlyInput();\nconst f = <form ref={early} onSubmit={(e) => e.x > 1}><Input /></form>;")).toEqual([]);
    expect(problems("const agentForm = useEarlyInput();\nconst f = <form\n  onSubmit={go}\n  ref={agentForm}\n><input /></form>;")).toEqual([]);
    expect(problems("const early = useEarlyInput<HTMLDivElement>();\nconst f = <section ref={early}><div><form><Input /></form></div></section>;")).toEqual([]);
    expect(problems("const f = <form><div ref={earlyFields}><Input /></div></form>;")).toEqual([]);
  });

  it("doesn't let a hook ref on one form or a sibling cover another", () => {
    const found = problems("const early = useEarlyInput();\nconst f = <div>\n<form ref={early}><Input /></form>\n<form><Input /></form>\n<div ref={early} />\n</div>;");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^x\.tsx:6:/);
  });

  it("takes a marker with a reason in the comment lines straight above the form, and only there", () => {
    expect(problems("const f = (\n  // early-input: not needed, it opens only after a click.\n  <form><Input /></form>\n);")).toEqual([]);
    expect(problems("const f = <Dialog>\n  {/* early-input: not needed, the dialog's portal mounts after hydration. */}\n  <form><Input /></form>\n</Dialog>;")).toEqual([]);
    expect(problems("const f = (\n  // early-input: not needed,\n  // because it opens only after a click.\n  <form><Input /></form>\n);")).toEqual([]);
    expect(problems("const f = (\n  // early-input: no\n  <form><Input /></form>\n);")).toEqual(["x.tsx:5: its early-input marker gives no reason"]);
    expect(problems("// early-input: not needed, it opens only after a click.\nconst g = 1;\nconst f = <form><Input /></form>;")).toHaveLength(1);
  });

  it("reads a form to its own end, past nested same-name tags and arrows in attributes", () => {
    const text = "<div a={() => 1 > 0}><div /><div>x</div></div><p />";
    expect(elementSpan(text, 0)).toEqual({ start: 0, open: 21, end: text.indexOf("<p") });
    expect(elementSpan('<form title=">" />', 0)).toEqual({ start: 0, open: 18, end: 18 });
    expect(elementSpan("<form><input />", 0)).toBeNull();
  });
});
