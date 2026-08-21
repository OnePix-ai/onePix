import { describe, expect, it } from "vitest";

import type { TemplateSummary } from "@onepix/contracts";

import {
  matchesTemplateEntry,
  matchesTemplateBundle,
  templateEntryRequest,
} from "../src/renderer/src/features/templates/template-entry.js";

const TEMPLATE = {
  agentMetadata: {
    compatibleInputs: [],
    summary: "Editorial text layout",
    tags: ["editorial"],
    visualTraits: ["bold-type"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "static",
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.image-editorial",
  parameters: {
    accent: { default: "#087d77", type: "string" },
    enabled: { type: "boolean" },
    weight: { maximum: 900, minimum: 300, type: "integer" },
  },
  version: "1.0.0",
} as TemplateSummary;

describe("template entry identity", () => {
  it("creates an immutable request from exact bundle identity", () => {
    const request = templateEntryRequest(TEMPLATE, 7);

    expect(request).toEqual({
      digest: TEMPLATE.digest,
      id: TEMPLATE.id,
      parameters: {
        accent: "#087d77",
        enabled: false,
        weight: 300,
      },
      requestId: 7,
      version: TEMPLATE.version,
    });
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(request.parameters)).toBe(true);
  });

  it("preserves a complete validated parameter selection", () => {
    const parameters = { accent: "#ff6600", enabled: true, weight: 650 };

    expect(templateEntryRequest(TEMPLATE, 2, parameters).parameters).toEqual(parameters);
    expect(() => templateEntryRequest(TEMPLATE, 2, {
      accent: "#ff6600",
      enabled: true,
      weight: 650.5,
    })).toThrow(TypeError);
    expect(() => templateEntryRequest(TEMPLATE, 2, {
      accent: "#ff6600",
      enabled: true,
    })).toThrow(TypeError);
  });

  it("requires a positive safe request ID", () => {
    expect(() => templateEntryRequest(TEMPLATE, 0)).toThrow(TypeError);
    expect(() => templateEntryRequest(TEMPLATE, 1.5)).toThrow(TypeError);
    expect(() => templateEntryRequest(TEMPLATE, Number.MAX_SAFE_INTEGER + 1))
      .toThrow(TypeError);
  });

  it("matches all three bundle identity fields", () => {
    const request = templateEntryRequest(TEMPLATE, 1);
    expect(matchesTemplateEntry(TEMPLATE, request)).toBe(true);
    expect(matchesTemplateEntry({ ...TEMPLATE, digest: "b".repeat(64) }, request))
      .toBe(false);
    expect(matchesTemplateEntry({ ...TEMPLATE, id: `${TEMPLATE.id}.other` }, request))
      .toBe(false);
    expect(matchesTemplateEntry({ ...TEMPLATE, version: "2.0.0" }, request))
      .toBe(false);
    expect(matchesTemplateBundle(TEMPLATE, request)).toBe(true);
  });
});
