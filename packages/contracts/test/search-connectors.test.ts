import { describe, expect, it } from "vitest";

import {
  searchConnectorCredentialRequestSchema,
  searchConnectorSettingsViewSchema,
  searchConnectorTestResultSchema,
} from "../src/index.js";

describe("search connector contracts", () => {
  it("projects configured state without exposing a key", () => {
    const view = searchConnectorSettingsViewSchema.parse({
      connectors: [
        { configured: true, enabled: true, id: "exa", primary: true },
        { configured: false, enabled: false, id: "tavily", primary: false },
      ],
      schema_version: 1,
    });

    expect(view.connectors.map(({ id }) => id)).toEqual(["exa", "tavily"]);
    expect(JSON.stringify(view)).not.toMatch(/secret|api.?key|token/iu);
  });

  it("accepts bounded connector credentials without including them in responses", () => {
    expect(searchConnectorCredentialRequestSchema.parse({
      connector_id: "tavily",
      secret: "tvly-fixture-secret",
    })).toMatchObject({ connector_id: "tavily" });
    expect(searchConnectorCredentialRequestSchema.safeParse({
      connector_id: "other",
      secret: "fixture",
    }).success).toBe(false);
    expect(searchConnectorCredentialRequestSchema.safeParse({
      connector_id: "exa",
      secret: " ",
    }).success).toBe(false);
  });

  it("defines a bounded public connector test result", () => {
    expect(searchConnectorTestResultSchema.parse({
      connector_id: "exa",
      schema_version: 1,
      status: "connected",
    })).toEqual({ connector_id: "exa", schema_version: 1, status: "connected" });
    expect(searchConnectorTestResultSchema.parse({
      connector_id: "tavily",
      error_code: "invalid_credential",
      schema_version: 1,
      status: "failed",
    })).toMatchObject({ error_code: "invalid_credential", status: "failed" });
  });
});
