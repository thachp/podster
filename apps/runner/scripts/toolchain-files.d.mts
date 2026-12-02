// Types for toolchain-files.mjs, so the tests that read its pins typecheck. It isn't packed.
export type Pin = { toolchain: "dotnet" | "java" | "python" | "rust"; arg: string; url: string; file: string; name: string; algorithm: "sha256" | "sha512"; sum: string };
export function pinned(dockerArch?: string, dir?: string): Promise<Pin[]>;
export function cacheKey(dockerArch?: string): Promise<string>;
