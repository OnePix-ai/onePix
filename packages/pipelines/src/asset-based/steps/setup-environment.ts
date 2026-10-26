import { assetBasedInputSchema } from "@onepix/application";
import {
  visionAnalysisResultSchema,
} from "@onepix/model-ports";

import {
  assetBasedAnalyzedAssetSchema,
  assetBasedContextSchema,
  type AssetBasedAnalyzedAsset,
  type AssetBasedContextV1,
} from "../contracts.js";
import { parseAssetBasedTemplateDescriptor } from "../descriptors.js";
import type {
  AssetBasedAnalysisPort,
  AssetBasedPlanningRuntime,
  AssetBasedPlanningServices,
} from "../services.js";
import { cancellationError, isCancellation, throwIfCancelled } from "../../cancellation.js";
import {
  assetBasedImageAnalysisFailure,
  assetBasedPlanningStateFailure,
  deepFreezeAssetBased,
} from "./state.js";

const videoFallbackDescription = "Video asset (analysis failed)";

function correlationId(index: number): string {
  return `correlation_${index.toString(36).padStart(24, "0")}an`;
}

function analysisPrompt(kind: "image" | "video"): string {
  return kind === "image"
    ? "Describe this image asset for short-form video scene planning. Respond in at most 120 words; describe the visible subject, appearance, action, and setting."
    : "Describe this video asset for short-form video scene planning. Respond in at most 120 words; describe the visible subject, appearance, action, and setting.";
}

async function analyzeAsset(
  asset: ReturnType<typeof assetBasedInputSchema.parse>["assets"][number],
  index: number,
  input: ReturnType<typeof assetBasedInputSchema.parse>,
  services: AssetBasedPlanningServices,
  signal: AbortSignal,
  runtime: AssetBasedPlanningRuntime,
): Promise<AssetBasedAnalyzedAsset> {
  const request: Parameters<AssetBasedAnalysisPort["analyze"]>[0] = Object.freeze({
    correlation_id: correlationId(index),
    inputs: [{ kind: asset.kind, resource: asset.resource }],
    max_output_tokens: 4_096,
    prompt: analysisPrompt(asset.kind),
    response_format: "text",
    selection: input.analysis_selection,
    task_id: runtime.taskId,
    temperature: 0,
  });
  try {
    throwIfCancelled(signal);
    const result = visionAnalysisResultSchema.parse(
      await services.analysis.analyze(request, signal),
    );
    throwIfCancelled(signal);
    if (result.response_format !== "text") throw new Error("Invalid response");
    return assetBasedAnalyzedAssetSchema.parse({
      ...asset,
      description: result.response,
    });
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    if (asset.kind === "video") {
      return assetBasedAnalyzedAssetSchema.parse({
        ...asset,
        description: videoFallbackDescription,
      });
    }
    throw assetBasedImageAnalysisFailure;
  }
}

export async function setupAssetBasedEnvironment(
  inputValue: unknown,
  services: AssetBasedPlanningServices,
  signal: AbortSignal,
  runtime: AssetBasedPlanningRuntime,
): Promise<AssetBasedContextV1> {
  const input = assetBasedInputSchema.parse(inputValue);
  if (input.assets.some((asset) => asset.resource.task_id !== runtime.taskId)) {
    throw assetBasedPlanningStateFailure;
  }
  throwIfCancelled(signal);
  const prepared = await services.composition?.prepare?.(runtime.taskId, signal);
  await services.workspace.prepare(runtime.taskId, signal);
  throwIfCancelled(signal);
  let template;
  try {
    template = parseAssetBasedTemplateDescriptor(
      await services.templates.describe(input.template, signal),
    );
  } catch (error) {
    if (isCancellation(error, signal)) throw cancellationError();
    throw assetBasedPlanningStateFailure;
  }
  if (
    template.bundle.id !== input.template.id ||
    template.bundle.version !== input.template.version ||
    template.bundle.digest !== input.template.digest ||
    template.canvas.width !== 1080 ||
    template.canvas.height !== 1920
  ) {
    throw assetBasedPlanningStateFailure;
  }
  const analyzedAssets: AssetBasedAnalyzedAsset[] = [];
  for (const [index, asset] of input.assets.entries()) {
    analyzedAssets.push(await analyzeAsset(
      asset,
      index,
      input,
      services,
      signal,
      runtime,
    ));
  }
  const parsed = assetBasedContextSchema.safeParse({
    analyzed_assets: analyzedAssets,
    ...(prepared ? { prepared_style: prepared.style, ...(prepared.recipes ? { prepared_recipes: prepared.recipes } : {}) } : {}),
    final_probe: null,
    final_video: null,
    input,
    inventory: [],
    progress: {
      completed_work: input.assets.length,
      total_work: input.assets.length + 7,
    },
    provider_snapshot: null,
    scenes: [],
    schema_version: 1,
    script: [],
    storyboard: null,
    tail_frame: null,
    task_id: runtime.taskId,
    template,
    title: null,
    warnings: [],
    workspace_path: `workspaces/${runtime.taskId}`,
  });
  if (!parsed.success) throw assetBasedPlanningStateFailure;
  return deepFreezeAssetBased(parsed.data);
}
