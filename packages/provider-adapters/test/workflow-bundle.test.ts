import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  compileComfyUiBundle,
  compileRunningHubSource,
  parseWorkflowSourceJson,
  workflowBundleSchema,
  workflowCatalogSchema,
} from "@onepix/provider-adapters";

const repositoryRoot = join(import.meta.dirname, "../../..");

function source(path: string, value: unknown): { readonly path: string; readonly text: string } {
  return { path, text: JSON.stringify(value) };
}

describe("workflow compiler", () => {
  it("parses the ComfyKit title DSL into required, exact-input, and upload bindings", () => {
    const bundle = compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": {
        _meta: { title: "$prompt.text!, $seed.value: stable seed" },
        class_type: "PromptNode",
        inputs: { text: "hello", value: 42 },
      },
      "2": {
        _meta: { title: "$~image.image~" },
        class_type: "LoadImage",
        inputs: { image: "placeholder.png" },
      },
      "3": {
        _meta: { title: "$output.image" },
        class_type: "SaveImage",
        inputs: {},
      },
    }));

    expect(bundle.descriptor.workflow_id).toBe("image-flux");
    expect(bundle.descriptor.parameter_schema).toEqual({
      properties: {
        image: { default: "placeholder.png", type: "string" },
        prompt: { type: "string" },
        seed: { default: 42, type: "number" },
      },
      required: ["prompt"],
      type: "object",
    });
    expect(bundle.inputs).toEqual([
      { input_field: "text", node_id: "1", parameter: "prompt", required: true, source: "parameter" },
      { input_field: "value", node_id: "1", parameter: "seed", required: false, source: "parameter" },
      { input_field: "image", node_id: "2", parameter: "image", required: false, source: "resource" },
    ]);
    expect(bundle.outputs).toEqual([
      { media_kind: "image", node_id: "3", output: "image" },
    ]);
    expect(workflowBundleSchema.parse(bundle)).toEqual(bundle);
  });

  it("keeps shorthand fields exact and rejects optional markers without scalar defaults", () => {
    expect(compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": {
        _meta: { title: "$prompt" },
        class_type: "PromptNode",
        inputs: { prompt: "hello", nested: { value: "not a default" } },
      },
      "2": {
        _meta: { title: "$output.image" },
        class_type: "SaveImage",
        inputs: {},
      },
    })).inputs[0]).toEqual({
      input_field: "prompt",
      node_id: "1",
      parameter: "prompt",
      required: false,
      source: "parameter",
    });

    expect(() => compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": {
        _meta: { title: "$settings" },
        class_type: "PromptNode",
        inputs: { settings: { style: "editorial" } },
      },
    }))).toThrow("scalar default");
  });

  it.each([
    ["SaveAudioMP3", "audio"],
    ["VHS_VideoCombine", "video"],
  ] as const)("recognizes the reviewed %s output class as %s", (class_type, media_kind) => {
    const bundle = compileComfyUiBundle(source("selfhost/output.json", {
      "1": { _meta: { title: "Reviewed output" }, class_type, inputs: {} },
    }));

    expect(bundle.outputs).toEqual([{ media_kind, node_id: "1", output: "output" }]);
  });

  it("does not turn arbitrary custom output classes into executable bindings", () => {
    const bundle = compileComfyUiBundle(source("selfhost/analysis.json", {
      "1": { _meta: { title: "$output.result" }, class_type: "CustomDisplayText", inputs: {} },
    }));

    expect(bundle.outputs).toEqual([]);
    expect(() => workflowBundleSchema.parse(bundle)).toThrow();
  });

  it("rejects duplicate keys and bounded-invalid graph sources before compilation", () => {
    expect(() => parseWorkflowSourceJson('{"1":{},"1":{}}')).toThrow("duplicate");
    expect(() => compileComfyUiBundle({
      path: "selfhost/image_flux.json",
      text: JSON.stringify(Object.fromEntries(Array.from({ length: 257 }, (_, index) => [String(index), {}]))),
    })).toThrow("node count");
    expect(() => compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": { _meta: { title: "$prompt" }, class_type: "PromptNode", inputs: { prompt: "x".repeat(65_537) } },
    }))).toThrow("string");
  });

  it("makes RunningHub sources visible but mapping-required without invented bindings", () => {
    const bundle = compileRunningHubSource(source("runninghub/image_flux.json", {
      workflowId: 123456,
      workflowName: "Flux image",
    }));

    expect(bundle.descriptor.workflow_id).toBe("image-flux");
    expect(bundle.availability).toBe("mapping-required");
    expect(bundle.inputs).toEqual([]);
    expect(bundle.outputs).toEqual([]);
    expect(bundle.remote_workflow_ref).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("loads the committed catalog as the honest sorted safe metadata boundary", async () => {
    const catalog = workflowCatalogSchema.parse(JSON.parse(await readFile(
      join(repositoryRoot, "resources/workflows/compiled/catalog.json"),
      "utf8",
    )));

    expect(catalog.entries).toHaveLength(29);
    expect(catalog.entries.filter(({ descriptor }) => descriptor.provider_id === "runninghub")).toHaveLength(21);
    expect(catalog.entries.filter(({ descriptor }) => descriptor.provider_id === "comfyui.local")).toHaveLength(8);
    expect(catalog.entries.filter(({ availability }) => availability === "ready")).toHaveLength(6);
    expect(catalog.entries.filter(({ availability }) => availability === "mapping-required")).toHaveLength(21);
    expect(catalog.entries.filter(({ availability }) => availability === "unsupported-output")).toHaveLength(2);
    expect(catalog.entries.every(({ descriptor }) => !/^\d+$/u.test(descriptor.workflow_id))).toBe(true);
    expect([...catalog.entries].map(({ descriptor }) =>
      `${descriptor.provider_id}:${descriptor.model_id}:${descriptor.workflow_id}`,
    )).toEqual([...catalog.entries].map(({ descriptor }) =>
      `${descriptor.provider_id}:${descriptor.model_id}:${descriptor.workflow_id}`,
    ).sort());
    expect(createHash("sha256").update(JSON.stringify(catalog)).digest("hex")).toMatch(/^[a-f0-9]{64}$/u);
  });
});
