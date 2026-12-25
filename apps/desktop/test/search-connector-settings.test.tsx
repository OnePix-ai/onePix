// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SearchConnectorId, SearchConnectorSettingsViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../src/preload/api.js";
import { SearchConnectorSettings } from
  "../src/renderer/src/features/settings/SearchConnectorSettings.js";
import { LocaleProvider } from "../src/renderer/src/localization/LocaleProvider.js";

type SearchApi = NonNullable<OnePixApi["searchConnectors"]>;
const CREDENTIAL_MASK = "••••••••••••";

afterEach(cleanup);

describe("SearchConnectorSettings", () => {
  it("lists only added services and requires a key before adding a remaining service", async () => {
    const api = searchApi();
    renderSettings(api);
    expect(await screen.findByTestId("search-connector-exa")).toBeTruthy();
    expect(screen.queryByTestId("search-connector-tavily")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Add search service" }));
    const form = screen.getByRole("form", { name: "Add search service" });
    const service = within(form).getByRole("combobox", { name: "Search service" });
    expect(within(service).queryByRole("option", { name: "Exa" })).toBeNull();
    expect(within(service).getByRole("option", { name: "Tavily" })).toBeTruthy();
    const add = within(form).getByRole("button", { name: "Add search service" });
    expect(add).toHaveProperty("disabled", true);

    await userEvent.type(within(form).getByLabelText("Tavily API key"), "tavily-user-secret");
    expect(add).toHaveProperty("disabled", false);
    await userEvent.click(add);

    await waitFor(() => expect(api.setCredential).toHaveBeenCalledWith(
      "tavily",
      "tavily-user-secret",
    ));
    const tavily = await screen.findByTestId("search-connector-tavily");
    expect(within(tavily).getByText("Disabled")).toBeTruthy();
    expect(api.setEnabled).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("tavily-user-secret");
  });

  it("renders a saved key as the fixed credential mask and clears a successful replacement", async () => {
    const api = searchApi();
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    await userEvent.click(within(exa).getByRole("button", { name: "Exa" }));
    const input = within(exa).getByLabelText("Exa API key") as HTMLInputElement;

    expect(input.type).toBe("password");
    expect(input.closest(".management-input")).toBeTruthy();
    expect(input.value).toBe("");
    expect(input.placeholder).toBe(CREDENTIAL_MASK);

    await userEvent.type(input, "exa-user-secret");
    await userEvent.click(within(exa).getByRole("button", { name: "Save key" }));

    await waitFor(() => expect(api.setCredential).toHaveBeenCalledWith("exa", "exa-user-secret"));
    expect(document.body.textContent).not.toContain("exa-user-secret");
    expect(input.value).toBe("");
    expect(input.placeholder).toBe(CREDENTIAL_MASK);
  });

  it("enables an added service only through its explicit action", async () => {
    const api = searchApi({
      connectors: [
        { configured: true, enabled: false, id: "exa", primary: false },
        { configured: false, enabled: false, id: "tavily", primary: false },
      ],
      schema_version: 1,
    });
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");

    await userEvent.click(within(exa).getByRole("button", { name: "Exa" }));
    await userEvent.click(within(exa).getByRole("button", { name: "Enable Exa" }));

    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith("exa", true));
    expect(within(exa).getByText("Enabled · Primary")).toBeTruthy();
  });

  it("announces a successful connector test as status", async () => {
    const api = searchApi();
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    await userEvent.click(within(exa).getByRole("button", { name: "Exa" }));
    await userEvent.click(within(exa).getByRole("button", { name: "Test connection" }));
    expect((await within(exa).findByRole("status")).textContent).toBe("Connection succeeded");
    expect(api.test).toHaveBeenCalledWith("exa");
  });

  it.each([
    ["invalid_credential", "Connection failed. Check the API key."],
    ["forbidden", "The service denied access. Check account permissions."],
    ["billing", "The service billing or quota limit was reached. Check the account."],
    ["quota", "The service billing or quota limit was reached. Check the account."],
    ["rate_limited", "Too many requests. Wait a moment and try again."],
    ["network", "The service could not be reached or timed out. Check the network and try again."],
    ["timeout", "The service could not be reached or timed out. Check the network and try again."],
    ["invalid_response", "The service returned an invalid response. Try again later."],
    ["unsafe_url", "The service returned an invalid response. Try again later."],
    ["upstream", "The service is temporarily unavailable. Try again later."],
    ["unavailable", "Connection failed. Try again."],
  ] as const)("announces sanitized %s failures with relevant recovery guidance", async (errorCode, message) => {
    const api = searchApi();
    api.test = vi.fn(async (connectorId: SearchConnectorId) => ({
      connector_id: connectorId,
      error_code: errorCode,
      schema_version: 1 as const,
      status: "failed" as const,
    }));
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    await userEvent.click(within(exa).getByRole("button", { name: "Exa" }));
    await userEvent.click(within(exa).getByRole("button", { name: "Test connection" }));

    expect((await within(exa).findByRole("alert")).textContent).toBe(message);
  });

  it("shows a generic failure when the test call rejects without exposing its error", async () => {
    const api = searchApi();
    api.test = vi.fn(async () => { throw new Error("provider echo: fixture-secret"); });
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    await userEvent.click(within(exa).getByRole("button", { name: "Exa" }));
    await userEvent.click(within(exa).getByRole("button", { name: "Test connection" }));

    expect((await within(exa).findByRole("alert")).textContent).toBe("Connection failed. Try again.");
    expect(document.body.textContent).not.toContain("fixture-secret");
  });

  it("replaces previous failure guidance after a successful retry", async () => {
    const api = searchApi();
    const success = api.test;
    api.test = vi.fn(async (connectorId: SearchConnectorId) => ({
      connector_id: connectorId,
      error_code: "invalid_response" as const,
      schema_version: 1 as const,
      status: "failed" as const,
    }));
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    await userEvent.click(within(exa).getByRole("button", { name: "Exa" }));
    await userEvent.click(within(exa).getByRole("button", { name: "Test connection" }));
    expect((await within(exa).findByRole("alert")).textContent).toBe(
      "The service returned an invalid response. Try again later.",
    );

    api.test = success;
    await userEvent.click(within(exa).getByRole("button", { name: "Test connection" }));
    expect((await within(exa).findByRole("status")).textContent).toBe("Connection succeeded");
    expect(within(exa).queryByRole("alert")).toBeNull();
  });

  it("makes a service primary, disables it, and removes it through explicit actions", async () => {
    const api = searchApi({
      connectors: [
        { configured: true, enabled: true, id: "exa", primary: true },
        { configured: true, enabled: true, id: "tavily", primary: false },
      ],
      schema_version: 1,
    });
    renderSettings(api);
    const tavily = await screen.findByTestId("search-connector-tavily");
    await userEvent.click(within(tavily).getByRole("button", { name: "Tavily" }));

    await userEvent.click(within(tavily).getByRole("button", { name: "Make primary" }));
    await waitFor(() => expect(api.setPrimary).toHaveBeenCalledWith("tavily"));
    expect(within(tavily).getByText("Enabled · Primary")).toBeTruthy();

    await userEvent.click(within(tavily).getByRole("button", { name: "Disable Tavily" }));
    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith("tavily", false));
    expect(within(tavily).getByText("Disabled")).toBeTruthy();

    await userEvent.click(within(tavily).getByRole("button", { name: "Remove Tavily" }));
    await waitFor(() => expect(api.removeCredential).toHaveBeenCalledWith("tavily"));
    expect(screen.queryByTestId("search-connector-tavily")).toBeNull();
  });

  it("keeps a replacement key in the field when saving fails", async () => {
    const api = searchApi();
    api.setCredential = vi.fn(async () => { throw new Error("save failed"); });
    renderSettings(api);
    const exa = await screen.findByTestId("search-connector-exa");
    await userEvent.click(within(exa).getByRole("button", { name: "Exa" }));
    const input = within(exa).getByLabelText("Exa API key") as HTMLInputElement;

    await userEvent.type(input, "exa-retry-secret");
    await userEvent.click(within(exa).getByRole("button", { name: "Save key" }));

    await waitFor(() => expect(input.value).toBe("exa-retry-secret"));
    expect(screen.getByText("Search service settings are unavailable.")).toBeTruthy();
  });
});

function searchApi(initial: SearchConnectorSettingsViewV1 = {
    connectors: [
      { configured: true, enabled: true, id: "exa" as const, primary: true },
      { configured: false, enabled: false, id: "tavily" as const, primary: false },
    ],
    schema_version: 1 as const,
  }): SearchApi {
  let current = initial;
  const update = (
    id: "exa" | "tavily",
    values: Partial<Pick<
      SearchConnectorSettingsViewV1["connectors"][number],
      "configured" | "enabled" | "primary"
    >>,
  ): SearchConnectorSettingsViewV1 => {
    current = {
      ...current,
      connectors: [
        id === "exa" ? { ...current.connectors[0], ...values } : current.connectors[0],
        id === "tavily" ? { ...current.connectors[1], ...values } : current.connectors[1],
      ],
    };
    return current;
  };
  const selectPrimary = (): SearchConnectorSettingsViewV1 => {
    const selected = current.connectors.find(({ enabled, primary }) => enabled && primary)?.id ??
      current.connectors.find(({ enabled }) => enabled)?.id;
    current = {
      ...current,
      connectors: [
        { ...current.connectors[0], primary: selected === "exa" },
        { ...current.connectors[1], primary: selected === "tavily" },
      ],
    };
    return current;
  };
  return {
    get: vi.fn(async () => current),
    removeCredential: vi.fn(async (id) => {
      update(id, { configured: false, enabled: false, primary: false });
      return selectPrimary();
    }),
    setCredential: vi.fn(async (id) => update(id, { configured: true })),
    setEnabled: vi.fn(async (id, enabled) => {
      update(id, { enabled, ...(enabled ? {} : { primary: false }) });
      return selectPrimary();
    }),
    setPrimary: vi.fn(async (id) => {
      current = {
        ...current,
        connectors: [
          { ...current.connectors[0], primary: id === "exa" },
          { ...current.connectors[1], primary: id === "tavily" },
        ],
      };
      return current;
    }),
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
