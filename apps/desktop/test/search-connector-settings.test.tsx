// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SearchConnectorSettingsViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../src/preload/api.js";
import { SearchConnectorSettings } from
  "../src/renderer/src/features/settings/SearchConnectorSettings.js";
import { LocaleProvider } from "../src/renderer/src/localization/LocaleProvider.js";

type SearchApi = NonNullable<OnePixApi["searchConnectors"]>;

afterEach(cleanup);

describe("SearchConnectorSettings", () => {
  it("saves a user key without rendering it and enables the connector", async () => {
    const api = searchApi();
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");

    await userEvent.type(within(exa).getByLabelText("Exa API key"), "exa-user-secret");
    await userEvent.click(within(exa).getByRole("button", { name: "Save key" }));

    await waitFor(() => expect(api.setCredential).toHaveBeenCalledWith("exa", "exa-user-secret"));
    expect(document.body.textContent).not.toContain("exa-user-secret");
    expect((within(exa).getByLabelText("Exa API key") as HTMLInputElement).value).toBe("");
  });

  it("tests one connector and shows a bounded result", async () => {
    const api = searchApi();
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    await userEvent.click(within(exa).getByRole("button", { name: "Test connection" }));
    expect(await within(exa).findByText("Connection succeeded")).toBeTruthy();
    expect(api.test).toHaveBeenCalledWith("exa");
  });

  it("keeps a replacement key in the field when saving fails", async () => {
    const api = searchApi();
    api.setCredential = vi.fn(async () => { throw new Error("save failed"); });
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    const input = within(exa).getByLabelText("Exa API key") as HTMLInputElement;

    await userEvent.type(input, "exa-retry-secret");
    await userEvent.click(within(exa).getByRole("button", { name: "Save key" }));

    await waitFor(() => expect(input.value).toBe("exa-retry-secret"));
    expect(screen.getByText("Search service settings are unavailable.")).toBeTruthy();
  });
});

function searchApi(): SearchApi {
  const configured: SearchConnectorSettingsViewV1 = {
    connectors: [
      { configured: true, enabled: true, id: "exa" as const, primary: true },
      { configured: false, enabled: false, id: "tavily" as const, primary: false },
    ],
    schema_version: 1 as const,
  };
  return {
    get: vi.fn(async () => configured),
    removeCredential: vi.fn(async () => configured),
    setCredential: vi.fn(async () => configured),
    setEnabled: vi.fn(async () => configured),
    setPrimary: vi.fn(async () => configured),
    test: vi.fn(async (connectorId) => ({
      connector_id: connectorId,
      schema_version: 1 as const,
      status: "connected" as const,
    })),
  };
}

function renderSettings(api: SearchApi): void {
  render(
    <LocaleProvider
      settings={{ get: async () => ({}), update: async (value) => value }}
      systemLanguages={["en-US"]}
    >
      <SearchConnectorSettings api={api} />
    </LocaleProvider>,
  );
}
