import { createAssetBasedInput } from "@onepix/application";
import { templateSummarySchema } from "@onepix/contracts";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { createAssetPipelineRequest } from "../src/renderer/src/features/tasks/asset-create-request.js";

const template = templateSummarySchema.parse({
  agentMetadata: {
    compatibleInputs: [],
    summary: "Asset staging layout",
    tags: ["asset-first"],
    visualTraits: ["portrait"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  digest: "a".repeat(64),
  displayName: "Asset Composer",
  hidden: true,
  id: "onepix.1080x1920.asset-default",
  parameters: {},
  version: "1.0.0",
});

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: String(index).repeat(64),
    id: `res_01j0000000000000000000000${String(index)}`,
    schema_version: 1,
    task_id: "task_asset_a",
  });
}

describe("Asset Create request", () => {
  it("builds one exact normalized asset-based@1.0.0 request", () => {
    const request = createAssetPipelineRequest({
      assets: [
        { display_name: "portrait.webp", kind: "image", resource: resource(1) },
        { display_name: "motion.mp4", kind: "video", resource: resource(2) },
      ],
      intent: "Build a calm visual story.",
      targetDurationSeconds: 45,
      template,
      title: "Quiet collection",
    });
    const templateRef = templateBundleRefSchema.parse({
      digest: template.digest,
      id: template.id,
      version: template.version,
    });

    expect(request).toEqual({
      input: createAssetBasedInput({
        assets: [
          { display_name: "portrait.webp", kind: "image", resource: resource(1) },
          { display_name: "motion.mp4", kind: "video", resource: resource(2) },
        ],
        intent: "Build a calm visual story.",
        schema_version: 1,
        target_duration_seconds: 45,
        template: templateRef,
        title: "Quiet collection",
      }, {
        defaultAnalysis: { model_id: "qwen-vl-max", provider_id: "dashscope" },
        defaultTemplate: templateRef,
      }),
      pipeline_id: "asset-based",
      pipeline_version: "1.0.0",
      schema_version: 1,
    });
  });

  it("rejects empty assets and any template other than the exact asset template", () => {
    expect(() => createAssetPipelineRequest({
      assets: [],
      intent: "",
      targetDurationSeconds: 30,
      template,
      title: "",
    })).toThrow();

    expect(() => createAssetPipelineRequest({
      assets: [{ display_name: "portrait.webp", kind: "image", resource: resource(1) }],
      intent: "",
      targetDurationSeconds: 30,
      template: { ...template, id: "onepix.1080x1920.image-editorial" },
      title: "",
    })).toThrow();
  });
});
