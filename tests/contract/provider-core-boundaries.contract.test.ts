import { readdir, readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const providerAdaptersRoot = new URL("../../packages/provider-adapters/src/", import.meta.url);

async function readProviderAdapterSources(directory = providerAdaptersRoot): Promise<string> {
  const entries = await readdir(directory, { withFileTypes: true });
  const sources = await Promise.all(entries.map(async (entry) => {
    const path = new URL(entry.name, directory);
    if (entry.isDirectory()) {
      return readProviderAdapterSources(new URL(`${entry.name}/`, directory));
    }
    return entry.isFile() && /\.tsx?$/u.test(entry.name) ? readFile(path, "utf8") : "";
  }));
  return sources.join("\n");
}

describe("PROVIDER_CORE provider adapter boundaries", () => {
  it("keeps provider adapters free of forbidden imports and direct global fetch", async () => {
    const source = await readProviderAdapterSources();
    expect(source).not.toMatch(
      /from\s+["'](?:electron|react|@onepix\/agent-contracts|openai|dashscope-sdk)["']/u,
    );
    expect(source).not.toMatch(/\bglobalThis\.fetch\b|\bfetch\s*\(/u);
  });
});
