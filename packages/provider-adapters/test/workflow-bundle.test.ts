import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  compileComfyUiBundle,
  compileComfyUiSource,
  compileRunningHubSource,
  assertWorkflowJsonBounds,
  assertWorkflowSourceBytes,
  parseWorkflowSourceJson,
  runningHubWorkflowSourceSchema,
  workflowJsonLimits,
  workflowBundleSchema,
  workflowCatalogSchema,
} from "@onepix/provider-adapters";

const repositoryRoot = join(import.meta.dirname, "../../..");

function source(path: string, value: unknown): { readonly path: string; readonly text: string } {
  return { path, text: JSON.stringify(value) };
}

describe("workflow compiler", () => {
  it("accepts only the reviewed strict RunningHub wrapper and preserves its internal identity", () => {
    const compiled = compileRunningHubSource(source("runninghub/image_flux.json", {
      source: "runninghub",
      workflow_id: "1983427617984585729",
    }));

    expect(runningHubWorkflowSourceSchema.parse(compiled.source)).toEqual({
      source: "runninghub",
      workflow_id: "1983427617984585729",
    });
    expect(compiled.workflow_id).toBe("image-flux");
    expect(compiled.source_sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(() => compileRunningHubSource(source("runninghub/image_flux.json", {
      source: "runninghub",
      workflow_id: 1983427617984585729,
    }))).toThrow("RunningHub");
    expect(() => compileRunningHubSource(source("runninghub/image_flux.json", {
      source: "runninghub",
      workflow_id: "0",
    }))).toThrow("RunningHub");
    expect(() => compileRunningHubSource(source("runninghub/image_flux.json", {
      source: "runninghub",
      workflow_id: "1",
      workflow_name: "Flux",
    }))).toThrow("RunningHub");
  });

  it("parses the ComfyKit title DSL into required, exact-input, and upload bindings", () => {
    const bundle = compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": {
        _meta: { title: "$prompt.text!, $seed.value: stable seed" },
        class_type: "PromptNode",
        inputs: { text: "hello", value: 42 },
      },
      "2": {
        _meta: { title: "$~image" },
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

  it("accepts both ComfyKit upload positions, required markers, descriptions, shorthand, and exact fields", () => {
    const bundle = compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": { _meta: { title: "$image.~image!, $prompt.text!: prompt text" }, class_type: "Input", inputs: { image: "input.png", text: "hello" } },
      "2": { _meta: { title: "$seed" }, class_type: "Input", inputs: { seed: 7 } },
      "3": { _meta: { title: "$output.image" }, class_type: "SaveImage", inputs: {} },
    }));

    expect(bundle.inputs).toEqual([
      { input_field: "image", node_id: "1", parameter: "image", required: true, source: "resource" },
      { input_field: "text", node_id: "1", parameter: "prompt", required: true, source: "parameter" },
      { input_field: "seed", node_id: "2", parameter: "seed", required: false, source: "parameter" },
    ]);
    expect(() => compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": { _meta: { title: "$image.image~" }, class_type: "Input", inputs: { image: "input.png" } },
    }))).toThrow("marker");
    expect(() => compileComfyUiBundle(source("selfhost/image_flux.json", {
      "1": { _meta: { title: "$image.missing" }, class_type: "Input", inputs: { image: "input.png" } },
    }))).toThrow("exact inputs key");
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
    const result = compileComfyUiSource(source("selfhost/analysis.json", {
      "1": { _meta: { title: "$output.result" }, class_type: "CustomDisplayText", inputs: {} },
    }));

    expect(result).toMatchObject({ availability: "unsupported-output", descriptor: { workflow_id: "analysis" } });
    expect("bundle" in result).toBe(false);
    expect(() => compileComfyUiBundle(source("selfhost/analysis.json", {
      "1": { _meta: { title: "$output.result" }, class_type: "CustomDisplayText", inputs: {} },
    }))).toThrow("unsupported-output");
  });

  it.each(["input", "output"] as const)("enforces the shared 128-character %s node binding limit", (kind) => {
    const compile = (length: number) => compileComfyUiSource(source("selfhost/image_flux.json", {
      ["i".repeat(length)]: { _meta: { title: "$prompt" }, class_type: "Input", inputs: { prompt: "hello" } },
      ["o".repeat(length)]: { _meta: { title: "$output.image" }, class_type: "SaveImage", inputs: {} },
    }));

    expect(compile(128)).toMatchObject({ availability: "ready" });
    if (kind === "input") {
      expect(() => compileComfyUiSource(source("selfhost/image_flux.json", {
        ["i".repeat(129)]: { _meta: { title: "$prompt" }, class_type: "Input", inputs: { prompt: "hello" } },
        output: { _meta: { title: "$output.image" }, class_type: "SaveImage", inputs: {} },
      }))).toThrow();
    } else {
      expect(() => compileComfyUiSource(source("selfhost/image_flux.json", {
        input: { _meta: { title: "$prompt" }, class_type: "Input", inputs: { prompt: "hello" } },
        ["o".repeat(129)]: { _meta: { title: "$output.image" }, class_type: "SaveImage", inputs: {} },
      }))).toThrow();
    }
  });

  it("infers media capabilities from safe workflow identity or validated output media", () => {
    expect(compileComfyUiBundle(source("selfhost/tts_edge.json", {
      "1": { _meta: { title: "$output.audio" }, class_type: "SaveAudioMP3", inputs: {} },
    })).descriptor.capabilities).toEqual(["speech"]);
    expect(compileComfyUiBundle(source("selfhost/video_wan2.1_fusionx.json", {
      "1": { _meta: { title: "$output.video" }, class_type: "VHS_VideoCombine", inputs: {} },
    })).descriptor.capabilities).toEqual(["video"]);
    expect(compileRunningHubSource(source("runninghub/tts_edge.json", {
      source: "runninghub",
      workflow_id: "1",
    })).descriptor.capabilities).toEqual(["speech"]);
    expect(compileRunningHubSource(source("runninghub/af_scail.json", {
      source: "runninghub",
      workflow_id: "2",
    })).descriptor.capabilities).toEqual(["video"]);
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

  it("enforces each aggregate JSON bound independently with small helper fixtures", () => {
    const limits = workflowJsonLimits;
    expect(() => assertWorkflowJsonBounds({ a: { b: 1 } }, { ...limits, max_depth: 1 })).toThrow("depth");
    expect(() => assertWorkflowJsonBounds({ a: 1, b: 2 }, { ...limits, max_record_properties: 1 })).toThrow("record properties");
    expect(() => assertWorkflowJsonBounds({ a: 1, b: 2 }, { ...limits, total_values: 2 })).toThrow("total values");
    expect(() => assertWorkflowJsonBounds({ a: 1, b: 2 }, { ...limits, total_record_properties: 1 })).toThrow("total record properties");
    expect(() => assertWorkflowJsonBounds([1, 2], { ...limits, total_array_items: 1 })).toThrow("total array items");
    expect(() => assertWorkflowJsonBounds("abcd", { ...limits, max_string_length: 3 })).toThrow("string");
    expect(() => assertWorkflowSourceBytes("12345", 4)).toThrow("byte");
  });

  it("rejects unsafe graph shapes and keeps boolean, metadata, and ordering branches exact", () => {
    expect(() => assertWorkflowJsonBounds(undefined)).toThrow("non-JSON");
    expect(() => assertWorkflowJsonBounds(JSON.parse('{"__proto__":1}')))
      .toThrow("prototype key");
    expect(() => assertWorkflowJsonBounds({ ["k".repeat(257)]: 1 }))
      .toThrow("key length");
    expect(() => parseWorkflowSourceJson("[]")).toThrow("JSON object");
    expect(() => compileComfyUiSource(source("selfhost/123.json", {})))
      .toThrow("unsafe identity");
    expect(() => compileComfyUiSource(source("selfhost/image.json", { "1": null })))
      .toThrow("must be an object");
    expect(() => compileComfyUiSource(source("selfhost/image.json", {
      "1": { _meta: { title: "$prompt" }, class_type: "Input" },
    }))).toThrow("missing inputs");
    expect(() => compileComfyUiSource(source("selfhost/image.json", {
      "1": {
        _meta: { title: "$prompt.text, $prompt.other" },
        class_type: "Input",
        inputs: { other: "again", text: "first" },
      },
    }))).toThrow("duplicated");

    const compiled = compileComfyUiBundle(source("selfhost/image.json", {
      "1": {
        _meta: { title: "$enabled" },
        class_type: "Input",
        inputs: { enabled: true },
      },
      "2": { _meta: null, class_type: "Ignored", inputs: {} },
      "3": { _meta: { title: "$output.z" }, class_type: "SaveImage", inputs: {} },
      "4": { _meta: { title: "$output.a" }, class_type: "SaveImage", inputs: {} },
    }));
    expect(compiled.descriptor.parameter_schema).toMatchObject({
      properties: { enabled: { default: true, type: "boolean" } },
    });
    expect(compiled.outputs.map(({ output }) => output)).toEqual(["z", "a"]);
    expect(compileRunningHubSource(source("runninghub/digital_combination.json", {
      source: "runninghub",
      workflow_id: "1",
    })).descriptor.capabilities).toEqual(["video"]);
    expect(compileRunningHubSource(source("runninghub/af_motion.json", {
      source: "runninghub",
      workflow_id: "2",
    })).descriptor.capabilities).toEqual(["video"]);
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
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "comfyui.local" && descriptor.workflow_id === "tts-edge")?.descriptor.capabilities).toEqual(["speech"]);
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "comfyui.local" && descriptor.workflow_id === "video-wan2-1-fusionx")?.descriptor.capabilities).toEqual(["video"]);
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "comfyui.local" && descriptor.workflow_id === "analyse-video")?.descriptor.capabilities).toEqual(["video"]);
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "comfyui.local" && descriptor.workflow_id === "analyse-image")?.descriptor.capabilities).toEqual(["image"]);
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "runninghub" && descriptor.workflow_id === "video-understanding")?.descriptor.capabilities).toEqual(["video"]);
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "runninghub" && descriptor.workflow_id === "digital-combination")?.descriptor.capabilities).toEqual(["video"]);
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "runninghub" && descriptor.workflow_id === "af-scail")).toMatchObject({
      availability: "mapping-required",
      descriptor: { capabilities: ["video"] },
    });
    expect(catalog.entries.find(({ descriptor }) => descriptor.provider_id === "runninghub" && descriptor.workflow_id === "digital-customize")?.descriptor.capabilities).toEqual(["image"]);
    expect([...catalog.entries].map(({ descriptor }) =>
      `${descriptor.provider_id}:${descriptor.model_id}:${descriptor.workflow_id}`,
    )).toEqual([...catalog.entries].map(({ descriptor }) =>
      `${descriptor.provider_id}:${descriptor.model_id}:${descriptor.workflow_id}`,
    ).sort());
    expect(createHash("sha256").update(JSON.stringify(catalog)).digest("hex")).toMatch(/^[a-f0-9]{64}$/u);
  });
});
