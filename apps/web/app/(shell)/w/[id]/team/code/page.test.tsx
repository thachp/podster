import { describe, expect, it } from "vitest";
import { RedirectSignal } from "@/test/next-navigation";

const { default: CodeAndReleases } = await import("./page");

describe("Code and releases' old link", () => {
  it("lands on Settings' Code and releases, where it moved on 2026-11-29, and reads nothing", async () => {
    const landed = CodeAndReleases({ params: Promise.resolve({ id: "ws_1" }) });
    await expect(landed).rejects.toBeInstanceOf(RedirectSignal);
    await expect(landed).rejects.toThrow("/w/ws_1/settings?section=code");
  });
});
