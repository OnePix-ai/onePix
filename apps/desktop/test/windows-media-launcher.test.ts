import { describe, expect, it } from "vitest";

import { prewarmWindowsMediaLauncher } from "../src/utility/windows-media-launcher.js";

describe("Windows media launcher prewarming", () => {
  it("prepares only on Windows and contains transient failures", async () => {
    let prepareCalls = 0;
    const prepare = async (): Promise<void> => {
      prepareCalls += 1;
      throw new Error("transient compiler failure");
    };

    await expect(prewarmWindowsMediaLauncher({
      platform: "darwin",
      prepare,
    })).resolves.toBeUndefined();
    expect(prepareCalls).toBe(0);

    await expect(prewarmWindowsMediaLauncher({
      platform: "win32",
      prepare,
    })).resolves.toBeUndefined();
    expect(prepareCalls).toBe(1);
  });
});
