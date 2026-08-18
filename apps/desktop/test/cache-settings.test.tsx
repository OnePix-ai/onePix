// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnePixApi } from "../src/preload/api.js";
import { CacheSettings } from "../src/renderer/src/features/settings/CacheSettings.js";
import { LocaleProvider } from "../src/renderer/src/localization/LocaleProvider.js";

afterEach(cleanup);

describe("CacheSettings", () => {
  it("reports usage and refreshes after confirmed clearing", async () => {
    const storage: OnePixApi["storage"] = {
      cacheStatus: vi.fn(async () => ({ bytes: 1_024, entries: 2 })),
      clearCache: vi.fn(async () => ({
        cleared: true,
        removed: { bytes: 1_024, entries: 2 },
      })),
    };
    renderCache(storage);

    expect(await screen.findByText("2 entries · 1.0 KB")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear cache" }));

    await waitFor(() => expect(storage.clearCache).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(storage.cacheStatus).toHaveBeenCalledTimes(2));
  });

  it("shows a sanitized failure", async () => {
    const storage: OnePixApi["storage"] = {
      cacheStatus: vi.fn(async () => {
        throw new Error("/Users/alice/.onepix/cache/private.bin");
      }),
      clearCache: vi.fn(),
    };
    renderCache(storage);

    expect(await screen.findByText("Cache information is unavailable.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("/Users/alice");
  });
});

function renderCache(storage: OnePixApi["storage"]): void {
  render(
    <LocaleProvider
      settings={{ get: async () => ({}), update: async (value) => value }}
      systemLanguages={["en-US"]}
    >
      <CacheSettings storage={storage} />
    </LocaleProvider>,
  );
}
