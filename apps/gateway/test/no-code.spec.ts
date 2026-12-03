import { describe, expect, it } from "vitest";
import { CAPABILITIES, jsonSchema, toApiCall } from "../src/capabilities";

// A no-code task (the owner's ruling of 2026-12-03, issue 870). Rust decides whether the mark may be set; the gateway only
// carries create_task's boolean to the API as it was given.

describe("create_task's no_code", () => {
  const createTask = CAPABILITIES.find((c) => c.name === "create_task")!;

  it("is an optional boolean the tool schema describes", () => {
    const schema = jsonSchema(createTask) as { properties: Record<string, { type?: string; description?: string }>; required?: string[] };
    expect(schema.properties.no_code.type).toBe("boolean");
    expect(schema.properties.no_code.description).toMatch(/linked repository/);
    expect(schema.required ?? []).not.toContain("no_code");
  });

  it("is copied to the API's body as given, and left out when not given", () => {
    for (const value of [true, false]) {
      const call = toApiCall(createTask, { workspace_id: "w", title: "T", instructions: "I", no_code: value, idempotency_key: "k" });
      expect(JSON.parse(call.body!)).toEqual({ title: "T", instructions: "I", no_code: value });
    }
    const plain = toApiCall(createTask, { workspace_id: "w", title: "T", instructions: "I", idempotency_key: "k" });
    expect(JSON.parse(plain.body!)).not.toHaveProperty("no_code");
  });
});
