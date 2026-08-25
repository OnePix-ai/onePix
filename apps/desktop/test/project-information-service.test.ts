import { describe, expect, it, vi } from "vitest";

import { ProjectInformationService } from
  "../src/main/project-information-service.js";

describe("ProjectInformationService", () => {
  it("opens only the fixed onePix GitHub repository URL", async () => {
    const openExternal = vi.fn(async () => undefined);
    const service = new ProjectInformationService({ openExternal });

    await expect(service.openRepository()).resolves.toBeUndefined();

    expect(openExternal).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenCalledWith(
      "https://github.com/OnePix-ai/onePix",
    );
  });
});
