import { describe, expect, it } from "vitest";

import {
  createAssetBasedInput,
  type Clock,
} from "@onepix/application";
import {
  resourceRefSchema,
  templateBundleRefSchema,
  type TemplateBundleRef,
} from "@onepix/domain";

import {
  assetBasedContextSchema,
  determineAssetBasedTitle,
  setupAssetBasedEnvironment,
  type AssetBasedAnalysisPort,
  type AssetBasedPlanningRuntime,
  type AssetBasedPlanningServices,
  type AssetBasedTemplateDescriptor,
} from "../src/index.js";

const taskId = "task_asset_setup";
const fixedClock: Clock = {
  now: () => new Date("2026-08-03T05:06:07.000Z"),
};
const signal = new AbortController().signal;
const template = templateBundleRefSchema.parse({
  digest: "a".repeat(64),
  id: "onepix.1080x1920.asset-default",
  version: "1.0.0",
});
const ANALYSIS_SELECTION = {
  model_id: "qwen-vl-max",
  profile_id: "provider_profile_01j00000000000000000000001",
  provider_id: "dashscope",
} as const;
const TEXT_SELECTION = {
  model_id: "qwen-max",
  profile_id: "provider_profile_01j00000000000000000000002",
  provider_id: "dashscope",
} as const;
const SPEECH_SELECTION = {
  model_id: "speech-model",
  profile_id: "provider_profile_01j00000000000000000000003",
  provider_id: "fixture",
} as const;

function resource(index: number, owner = taskId) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: owner,
  });
}

function fixture(options: {
  readonly analyze?: AssetBasedAnalysisPort["analyze"];
  readonly assets?: readonly {
    readonly display_name: string;
    readonly kind: "image" | "video";
    readonly resource: ReturnType<typeof resource>;
  }[];
  readonly title?: string;
} = {}) {
  const assets = options.assets ?? [
    { display_name: "cover.png", kind: "image" as const, resource: resource(1) },
    { display_name: "clip.mp4", kind: "video" as const, resource: resource(2) },
  ];
  const input = createAssetBasedInput({
    analysis_selection: ANALYSIS_SELECTION,
    assets,
    intent: "Introduce the collection",
    schema_version: 2,
    speech: { mode: "direct", selection: SPEECH_SELECTION },
    text_selection: TEXT_SELECTION,
    ...(options.title === undefined ? {} : { title: options.title }),
  }, {
    defaultTemplate: template,
  });
  const calls: {
    readonly analysis: unknown[];
    readonly templates: TemplateBundleRef[];
    readonly workspace: string[];
  } = { analysis: [], templates: [], workspace: [] };
  const descriptor: AssetBasedTemplateDescriptor = {
    bundle: template,
    canvas: { height: 1920, width: 1080 },
    compatible_resource_fields: [],
    default_parameters: { brand: "onePix" },
    frame_template: "onepix.1080x1920.asset-default",
  };
  const services: AssetBasedPlanningServices = {
    analysis: {
      async analyze(request, requestSignal) {
        calls.analysis.push(request);
        if (options.analyze !== undefined) {
          return options.analyze(request, requestSignal);
        }
        const kind = request.inputs[0]?.kind;
        return {
          adapter: { id: "dashscope", version: "1.0.0" },
          diagnostics: [],
          response: kind === "image" ? "A bright cover" : "A short product clip",
          response_format: "text",
        };
      },
    },
    templates: {
      async describe(bundle) {
        calls.templates.push(bundle);
        return descriptor;
      },
    },
    workspace: {
      async prepare(id) {
        calls.workspace.push(id);
      },
    },
  };
  const runtime: AssetBasedPlanningRuntime = { clock: fixedClock, taskId };
  return { calls, descriptor, input, runtime, services };
}

async function expectFrozenFailure(
  execution: Promise<unknown>,
  message: string,
): Promise<void> {
  try {
    await execution;
    throw new Error("Expected AssetBased failure");
  } catch (error) {
    expect(error).toEqual({
      code: "WORKFLOW_FAILED",
      message,
      retryable: false,
    });
    expect(Object.isFrozen(error)).toBe(true);
  }
}

describe("AssetBased setup stages", () => {
  it("prepares once and analyzes ordered opaque resources with exact vision requests", async () => {
    const value = fixture();
    const context = await setupAssetBasedEnvironment(
      value.input,
      value.services,
      signal,
      value.runtime,
    );

    expect(value.calls.workspace).toEqual([taskId]);
    expect(value.calls.templates).toEqual([template]);
    expect(value.calls.analysis).toEqual([
      {
        correlation_id: "correlation_000000000000000000000000an",
        inputs: [{ kind: "image", resource: resource(1) }],
        max_output_tokens: 4_096,
        prompt: "Describe this image asset for short-form video scene planning. Respond in at most 120 words; describe the visible subject, appearance, action, and setting.",
        response_format: "text",
        selection: value.input.analysis_selection,
        task_id: taskId,
        temperature: 0,
      },
      {
        correlation_id: "correlation_000000000000000000000001an",
        inputs: [{ kind: "video", resource: resource(2) }],
        max_output_tokens: 4_096,
        prompt: "Describe this video asset for short-form video scene planning. Respond in at most 120 words; describe the visible subject, appearance, action, and setting.",
        response_format: "text",
        selection: value.input.analysis_selection,
        task_id: taskId,
        temperature: 0,
      },
    ]);
    expect(context.analyzed_assets.map((asset) => asset.description)).toEqual([
      "A bright cover",
      "A short product clip",
    ]);
    expect(context).toMatchObject({
      final_probe: null,
      final_video: null,
      inventory: [],
      progress: { completed_work: 2, total_work: 9 },
      provider_snapshot: null,
      scenes: [],
      storyboard: null,
      tail_frame: null,
      task_id: taskId,
      template: value.descriptor,
      title: null,
      warnings: [],
      workspace_path: `workspaces/${taskId}`,
    });
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.analyzed_assets)).toBe(true);
  });

  it("fails closed for image errors but characterizes video errors as a fallback", async () => {
    const imageFailure = fixture({
      analyze: async () => {
        throw new Error("provider body /private/secret");
      },
      assets: [{ display_name: "cover.png", kind: "image", resource: resource(1) }],
    });
    await expectFrozenFailure(
      setupAssetBasedEnvironment(
        imageFailure.input,
        imageFailure.services,
        signal,
        imageFailure.runtime,
      ),
      "AssetBased image analysis failed",
    );

    const videoFailure = fixture({
      analyze: async () => {
        throw new Error("provider body /private/secret");
      },
      assets: [{ display_name: "clip.mp4", kind: "video", resource: resource(2) }],
    });
    const context = await setupAssetBasedEnvironment(
      videoFailure.input,
      videoFailure.services,
      signal,
      videoFailure.runtime,
    );
    expect(context.analyzed_assets[0]?.description).toBe(
      "Video asset (analysis failed)",
    );
  });

  it("never converts cancellation into a video-analysis fallback", async () => {
    const controller = new AbortController();
    const value = fixture({
      analyze: async () => {
        controller.abort();
        throw new DOMException("cancelled", "AbortError");
      },
      assets: [{ display_name: "clip.mp4", kind: "video", resource: resource(2) }],
    });

    await expect(setupAssetBasedEnvironment(
      value.input,
      value.services,
      controller.signal,
      value.runtime,
    )).rejects.toEqual({
      code: "TASK_CANCELLED",
      message: "Pipeline execution cancelled",
      retryable: false,
    });
  });

  it("rejects cross-task resources before workspace or provider work", async () => {
    const value = fixture({
      assets: [{
        display_name: "cover.png",
        kind: "image",
        resource: resource(1, "task_foreign"),
      }],
    });

    await expectFrozenFailure(
      setupAssetBasedEnvironment(
        value.input,
        value.services,
        signal,
        value.runtime,
      ),
      "AssetBased planning state is invalid",
    );
    expect(value.calls.workspace).toEqual([]);
    expect(value.calls.analysis).toEqual([]);
  });

  it("preserves a supplied or empty title and advances deterministic work", async () => {
    for (const title of ["Collection", ""] as const) {
      const value = fixture({
        assets: [{ display_name: "cover.png", kind: "image", resource: resource(1) }],
        title,
      });
      const setup = await setupAssetBasedEnvironment(
        value.input,
        value.services,
        signal,
        value.runtime,
      );
      const titled = await determineAssetBasedTitle(setup);

      expect(titled.title).toBe(title);
      expect(titled.progress).toEqual({ completed_work: 2, total_work: 8 });
      expect(Object.isFrozen(titled)).toBe(true);
      expect(() => assetBasedContextSchema.parse({
        ...titled,
        analyzed_assets: [{
          ...titled.analyzed_assets[0]!,
          display_name: "other.png",
        }],
      })).toThrow();
    }
  });
});

it("prepares original style before production effects", async () => {
  const value = fixture();
  const calls: string[] = [];
  const services = { ...value.services, composition: {
    prepare: async () => { calls.push("prepare"); throw Error("selected_style_unavailable"); },
    compose: async () => { throw Error("unexpected composition"); },
  }, templates: { describe: async () => { calls.push("template"); throw Error("unexpected template"); } } };
  await expect(setupAssetBasedEnvironment(value.input, services, signal, value.runtime)).rejects.toThrow("selected_style_unavailable");
  expect(calls).toEqual(["prepare"]);
});
