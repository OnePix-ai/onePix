import { describe, expect, it } from "vitest";

import type { TemplateSummary } from "@onepix/contracts";

import {
  matchesTemplateEntry,
  templateEntryRequest,
} from "../src/renderer/src/features/templates/template-entry.js";

const TEMPLATE = {
  digest: "a".repeat(64),
  id: "onepix.1080x1920.image-editorial",
  version: "1.0.0",
} as TemplateSummary;

describe("template entry identity", () => {
  it("creates an immutable request from exact bundle identity", () => {
    const request = templateEntryRequest(TEMPLATE, 7);

    expect(request).toEqual({
      digest: TEMPLATE.digest,
      id: TEMPLATE.id,
      requestId: 7,
      version: TEMPLATE.version,
    });
    expect(Object.isFrozen(request)).toBe(true);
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
  });
});
