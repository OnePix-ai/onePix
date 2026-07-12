import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const testDirectory = dirname(fileURLToPath(import.meta.url));

describe("renderer layout runtime", () => {
  it("uses the project Electron executable without external browser discovery", async () => {
    const source = await readFile(join(testDirectory, "renderer-layout.test.ts"), "utf8");

    expect(source).toContain("_electron.launch");
    expect(source).toContain('projectRequire("electron")');
    expect(source).toContain("const electronLaunchTimeout = 10_000");
    expect(source).toContain("timeout: electronLaunchTimeout");
    expect(source).not.toContain("await page.close()");
    expect(source).not.toContain("chromium.executablePath");
    expect(source).not.toContain("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH");
    expect(source).not.toContain("/Applications/Google Chrome");
    expect(source).not.toContain("/Applications/Microsoft Edge");
    expect(source).not.toContain("/usr/bin/chromium");
  });
});
