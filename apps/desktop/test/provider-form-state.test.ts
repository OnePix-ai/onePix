import { describe, expect, it } from "vitest";

import { providerTemplateById } from "@onepix/provider-adapters";

import {
  initialProviderFieldValues,
  providerFieldsValid,
} from "../src/renderer/src/features/settings/provider-form-state.js";

describe("provider form endpoint policies", () => {
  it("accepts canonical HTTPS or exact loopback only for dual-policy origins", () => {
    for (const templateId of ["litellm-proxy", "oneapi"] as const) {
      const template = providerTemplateById(templateId);
      const initial = initialProviderFieldValues(template);
      for (const origin of [
        "https://llm.example.test",
        "http://127.0.0.1:4312",
      ]) {
        expect(providerFieldsValid(template, { ...initial, origin })).toBe(true);
      }
      for (const origin of [
        "http://localhost:4312",
        "http://127.0.0.1:4312/path",
        "https://user:pass@llm.example.test",
        "https://llm.example.test/path",
      ]) {
        expect(providerFieldsValid(template, { ...initial, origin })).toBe(false);
      }
    }
  });

  it("keeps loopback-only templates closed to exact loopback", () => {
    const template = providerTemplateById("ollama");
    const initial = initialProviderFieldValues(template);
    expect(providerFieldsValid(template, {
      ...initial,
      origin: "http://127.0.0.1:11434",
    })).toBe(true);
    expect(providerFieldsValid(template, {
      ...initial,
      origin: "https://ollama.example.test",
    })).toBe(false);
  });
});
