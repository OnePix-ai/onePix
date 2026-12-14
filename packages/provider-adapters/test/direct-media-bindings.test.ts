import { describe, expect, it } from "vitest";

import type { ModelDescriptor } from "@onepix/model-ports";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  directMediaModelBindingKey,
  directMediaProtocolBindingSchema,
  verifyDirectMediaProtocolBinding,
} from "@onepix/provider-adapters";

const ADAPTER = { id: "dashscope-media", version: "1.0.0" } as const;

function protocol(overrides: Partial<Parameters<typeof createDirectMediaProtocolBinding>[0]> = {}) {
  return createDirectMediaProtocolBinding({
    adapter: ADAPTER,
    capability: "image",
    input_roles: ["reference_image"],
    model_id: "wan2.7-image",
    model_version: "2026-01-01",
    operation: "dashscope-image",
    output_policy: "dashscope-managed",
    protocol: "dashscope-image-2.7-sync",
    provider_id: "dashscope",
    submission: "synchronous",
    supports_cancel: false,
    version: "1.0.0",
    ...overrides,
  });
}

describe("direct media protocol bindings", () => {
  it("keeps chat model punctuation away from generation protocols and rejects binding-key separators", () => {
    for (const model_id of ["qwen3-vl:8b", "@cf/vendor/vision", "ft:gpt-4o:organization::alias"]) {
      const vision = { capability: "vision", operation: "llm-vision", output_policy: "none", model_id } as const;
      expect(verifyDirectMediaProtocolBinding(protocol(vision)).model_id).toBe(model_id);
      expect(() => protocol({ model_id })).toThrow();
      expect(() => protocol({ ...vision, model_id: model_id + "\u0000unexpected" })).toThrow();
    }
  });

  it("binds the characterized WaveSpeed dual-audio protocol with its exact slash model identity", () => {
    const binding = protocol({
      adapter: { id: "wavespeed-avatar", version: "1.0.0" },
      capability: "video",
      input_roles: ["first_frame", "driving_audio_left", "driving_audio_right"],
      model_id: "wavespeed-ai/longcat-avatar-1.5/multi",
      model_version: "2026-11-05",
      operation: "wavespeed-avatar",
      output_policy: "wavespeed-managed",
      protocol: "wavespeed-avatar-v3-async",
      provider_id: "wavespeed",
      submission: "async-task",
    });
    expect(verifyDirectMediaProtocolBinding(structuredClone(binding))).toEqual(binding);
    const { digest: _bindingDigest, ...body } = binding;
    expect(() => createDirectMediaProtocolBinding({ ...body, capability: "image" })).toThrow();
    for (const model_id of ["../multi", "wavespeed-ai/../multi", "wavespeed-ai//multi", "wavespeed-ai/multi?key=x"]) {
      expect(() => createDirectMediaProtocolBinding({ ...body, model_id })).toThrow();
    }
  });

  it("computes and verifies one canonical digest while deeply freezing the result", () => {
    const binding = protocol();
    const verified = verifyDirectMediaProtocolBinding(structuredClone(binding));

    expect(binding.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(verified).toEqual(binding);
    expect(Object.isFrozen(binding)).toBe(true);
    expect(Object.isFrozen(binding.adapter)).toBe(true);
    expect(Object.isFrozen(binding.input_roles)).toBe(true);
    expect(Object.isFrozen(verified)).toBe(true);
    expect(() => (binding.input_roles as string[]).push("first_frame")).toThrow();
  });

  it("rejects arbitrary or stale digests, unknown keys, duplicate roles, and invalid operation capability pairs", () => {
    const binding = protocol();
    const { digest: _digest, ...body } = binding;
    expect(() => directMediaProtocolBindingSchema.parse({
      ...binding,
      digest: "a".repeat(64),
    })).toThrow();
    expect(() => directMediaProtocolBindingSchema.parse({
      ...binding,
      output_policy: "same-origin",
    })).toThrow();
    expect(() => createDirectMediaProtocolBinding({
      ...body,
      input_roles: ["reference_image", "reference_image"],
    })).toThrow();
    expect(() => createDirectMediaProtocolBinding({
      ...body,
      capability: "video",
    } as never)).toThrow();
    expect(() => createDirectMediaProtocolBinding({
      ...body,
      version: "latest",
    })).toThrow();
    expect(() => directMediaProtocolBindingSchema.parse({
      ...binding,
      output_hosts: ["vendor.example"],
    })).toThrow();
  });
});

describe("exact direct media parameters", () => {
  it("accepts bounded strings and rejects values outside the declared length", () => {
    const validator = createDirectMediaParameterValidator({
      negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
    });

    expect(validator.parse({ negative_prompt: "low quality" })).toEqual({
      negative_prompt: "low quality",
    });
    expect(validator.parameter_schema).toMatchObject({
      properties: {
        negative_prompt: { maxLength: 500, minLength: 0, type: "string" },
      },
    });
    expect(() => validator.parse({ negative_prompt: "x".repeat(501) })).toThrow();
    expect(() => validator.parse({ negative_prompt: 1 })).toThrow();
  });

  it("accepts only declared keys, exact enums, and configured numeric ranges", () => {
    const validator = createDirectMediaParameterValidator({
      guidance: { kind: "number", maximum: 20, minimum: 0, required: true },
      quality: { default: "standard", kind: "enum", values: ["standard", "high"] },
      safety: { default: true, kind: "boolean" },
      steps: { kind: "integer", maximum: 50, minimum: 1 },
    });

    const parsed = validator.parse({ guidance: 7.5, quality: "high", steps: 20 });
    expect(parsed).toEqual({ guidance: 7.5, quality: "high", safety: true, steps: 20 });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(validator)).toBe(true);
    expect(Object.isFrozen(validator.parameter_schema)).toBe(true);
    expect(validator.parameter_schema).toMatchObject({
      additionalProperties: false,
      required: ["guidance"],
      type: "object",
    });

    for (const invalid of [
      { guidance: 1, quality: "ultra" },
      { guidance: -0.1 },
      { guidance: 21 },
      { guidance: 1, steps: 1.5 },
      { guidance: 1, safety: null },
      { guidance: 1, unknown: true },
      { quality: "high" },
    ]) {
      expect(() => validator.parse(invalid)).toThrow();
    }
  });

  it("publishes and enforces exact-one parameter groups", () => {
    const validator = createDirectMediaParameterValidator({
      duration: { kind: "integer", maximum: 15, minimum: 4 },
      frames: { kind: "integer", maximum: 289, minimum: 29 },
      watermark: { default: false, kind: "boolean" },
    }, {
      exactly_one_of: ["duration", "frames"],
    });

    expect(validator.parameter_schema).toMatchObject({
      oneOf: [
        { required: ["duration"] },
        { required: ["frames"] },
      ],
    });
    expect(validator.parse({ duration: 5 })).toEqual({ duration: 5, watermark: false });
    expect(validator.parse({ frames: 33 })).toEqual({ frames: 33, watermark: false });
    expect(() => validator.parse({})).toThrow();
    expect(() => validator.parse({ duration: 5, frames: 33 })).toThrow();
  });

  it("publishes and enforces bounded string parameters", () => {
    const validator = createDirectMediaParameterValidator({
      negative_prompt: {
        default: "",
        kind: "string",
        maximum_length: 2_500,
        minimum_length: 0,
      },
    });

    expect(validator.parameter_schema).toMatchObject({
      properties: {
        negative_prompt: {
          default: "",
          maxLength: 2_500,
          minLength: 0,
          type: "string",
        },
      },
    });
    expect(validator.parse({ negative_prompt: "no camera shake" })).toEqual({
      negative_prompt: "no camera shake",
    });
    expect(() => validator.parse({ negative_prompt: "x".repeat(2_501) })).toThrow();
    expect(() => validator.parse({ negative_prompt: 1 })).toThrow();
  });

  it("rejects invalid definitions and provider-controlled parameter keys", () => {
    expect(() => createDirectMediaParameterValidator({
      quality: { kind: "enum", values: ["high", "high"] },
    })).toThrow();
    expect(() => createDirectMediaParameterValidator({
      steps: { kind: "integer", maximum: 1, minimum: 2 },
    })).toThrow();
    expect(() => createDirectMediaParameterValidator({
      model_id: { kind: "enum", values: ["other-model"] },
    })).toThrow();
    expect(() => createDirectMediaParameterValidator({
      api_key: { kind: "boolean" },
    })).toThrow();
    expect(() => createDirectMediaParameterValidator({
      operation: { kind: "enum", values: ["override"] },
    })).toThrow();
    expect(() => createDirectMediaParameterValidator({
      prompt: { kind: "string", maximum_length: 1, minimum_length: 2 },
    })).toThrow();
  });

  it.each([
    "constructor",
    "__proto__",
    "prototype",
    "transport",
    "capability",
    "adapter",
  ])("rejects the reserved definition name %s", (name) => {
    const definitions = JSON.parse(JSON.stringify({
      [name]: { kind: "boolean" },
    })) as Parameters<typeof createDirectMediaParameterValidator>[0];

    expect(() => createDirectMediaParameterValidator(definitions)).toThrow();
  });

  it.each([
    "constructor",
    "__proto__",
    "prototype",
    "transport",
    "capability",
    "adapter",
    "unknown",
  ])("rejects the unknown supplied key %s instead of discarding it", (name) => {
    const validator = createDirectMediaParameterValidator({
      transport_strength: { kind: "number", maximum: 1, minimum: 0 },
    });
    const supplied = JSON.parse(JSON.stringify({
      [name]: true,
      transport_strength: 0.5,
    })) as Record<string, unknown>;

    expect(() => validator.parse(supplied)).toThrow();
  });

  it("preserves legitimate names adjacent to reserved control names", () => {
    const validator = createDirectMediaParameterValidator({
      adapter_strength: { kind: "number", maximum: 1, minimum: 0 },
      capability_hint: { kind: "enum", values: ["image", "video"] },
      transport_mode: { kind: "enum", values: ["quality", "speed"] },
    });

    expect(validator.parse({
      adapter_strength: 0.75,
      capability_hint: "image",
      transport_mode: "quality",
    })).toEqual({
      adapter_strength: 0.75,
      capability_hint: "image",
      transport_mode: "quality",
    });
  });
});

describe("direct media model bindings", () => {
  it("binds an exact model identity and parameter descriptor", () => {
    const parameters = createDirectMediaParameterValidator({
      quality: { kind: "enum", values: ["standard", "high"] },
    });
    const model: ModelDescriptor = {
      adapter: ADAPTER,
      capabilities: ["image"],
      input_modalities: ["text", "image"],
      model_id: "wan2.7-image",
      output_modalities: ["image"],
      parameter_schema: parameters.parameter_schema,
      provider_id: "dashscope",
      verified: true,
      version: "2026-01-01",
    };
    const binding = createDirectMediaModelBinding({
      model,
      parameters,
      profile_id: "provider_profile_01j00000000000000000000000",
      protocol: protocol(),
    });

    expect(directMediaModelBindingKey(binding)).toBe(
      "provider_profile_01j00000000000000000000000\u0000dashscope\u0000wan2.7-image\u00002026-01-01\u0000dashscope-media\u00001.0.0\u0000image",
    );
    expect(Object.isFrozen(binding)).toBe(true);
    expect(Object.isFrozen(binding.protocol)).toBe(true);
  });

  it.each([
    ["provider", { provider_id: "dashscope-alt" }],
    ["model", { model_id: "wan2.7-image-pro" }],
    ["model version", { model_version: "2026-02-01" }],
    ["adapter", { adapter: { id: "dashscope-media", version: "1.0.1" } }],
    ["capability", { capability: "video", operation: "dashscope-video" }],
  ] as const)("rejects a %s mismatch", (_label, override) => {
    const parameters = createDirectMediaParameterValidator({});
    const model: ModelDescriptor = {
      adapter: ADAPTER,
      capabilities: ["image"],
      input_modalities: ["text"],
      model_id: "wan2.7-image",
      output_modalities: ["image"],
      parameter_schema: parameters.parameter_schema,
      provider_id: "dashscope",
      verified: true,
      version: "2026-01-01",
    };

    expect(() => createDirectMediaModelBinding({
      model,
      parameters,
      profile_id: "provider_profile_01j00000000000000000000000",
      protocol: protocol(override),
    })).toThrow();
  });

  it("rejects a model parameter descriptor that does not match its validator", () => {
    const parameters = createDirectMediaParameterValidator({});
    const model: ModelDescriptor = {
      adapter: ADAPTER,
      capabilities: ["image"],
      input_modalities: ["text"],
      model_id: "wan2.7-image",
      output_modalities: ["image"],
      parameter_schema: {},
      provider_id: "dashscope",
      verified: true,
      version: "2026-01-01",
    };
    expect(() => createDirectMediaModelBinding({
      model,
      parameters,
      profile_id: "provider_profile_01j00000000000000000000000",
      protocol: protocol(),
    })).toThrow();
  });
});
