import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const sourceRoot = join(import.meta.dirname, "..", "src", "main");

describe("current settings storage boundary", () => {
  it("contains no legacy migration or legacy credential path in production composition", async () => {
    const main = await readFile(join(sourceRoot, "index.ts"), "utf8");
    const settings = await readFile(join(sourceRoot, "settings-service.ts"), "utf8");
    const catalog = await readFile(join(sourceRoot, "provider-settings-catalog.ts"), "utf8");

    for (const source of [main, settings, catalog]) {
      expect(source).not.toMatch(
        /migrateLegacyProviderSettings|readLegacyProviderSettings|provider-settings-migration|provider-credentials\.bin/,
      );
    }
  });
});
