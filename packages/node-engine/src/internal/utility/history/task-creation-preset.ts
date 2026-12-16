import {
  actionTransferInputSchema,
  assetBasedInputSchema,
  digitalHumanInputSchema,
  imageToVideoInputSchema,
  standardInputSchema,
  resolveStandardAuthoring,
  type CapabilitySelection,
  type NormalizedSpeechInput,
} from "@onepix/application";
import {
  taskCreationPresetSchema,
  type TaskCreationPresetV1,
  type TaskCreationWarning,
} from "@onepix/contracts";
import type { ProjectId } from "@onepix/domain";
import type { HistoryStoredBundle } from "@onepix/persistence";

export interface TaskCreationPresetProjectionContext {
  readonly display_title?: string;
  readonly project_available?: boolean;
  readonly project_id?: ProjectId;
  readonly workspace_available?: boolean;
}

function selection(selection: CapabilitySelection) {
  return {
    model_id: selection.model_id,
    profile_id: selection.profile_id,
    provider_id: selection.provider_id,
    ...(selection.workflow_id === undefined
      ? {}
      : { workflow_id: selection.workflow_id }),
  };
}

function speech(value: NormalizedSpeechInput) {
  return {
    mode: value.mode,
    selection: selection(value.selection),
    speed: value.speed,
    voice_id: value.voice_id,
  };
}

function sourceDisplayTitle(value: string, fallback: string): string {
  const normalized = value.trim() || fallback;
  return [...normalized].slice(0, 256).join("");
}

function base(
  bundle: HistoryStoredBundle,
  context: TaskCreationPresetProjectionContext,
  fallbackTitle: string,
  warnings: readonly TaskCreationWarning[],
) {
  return {
    ...(context.project_id === undefined ? {} : { project_id: context.project_id }),
    schema_version: 1 as const,
    source_task_id: bundle.run.task_id,
    source_display_title: sourceDisplayTitle(
      context.display_title ?? fallbackTitle,
      bundle.run.pipeline_id,
    ),
    warnings,
  };
}

export function projectTaskCreationPreset(
  bundle: HistoryStoredBundle,
  context: TaskCreationPresetProjectionContext = {},
): TaskCreationPresetV1 | undefined {
  if (
    bundle.run.status !== "completed" ||
    context.project_available === false ||
    context.workspace_available === false
  ) {
    return undefined;
  }
  const input = bundle.metadata?.input;
  switch (bundle.run.pipeline_id) {
    case "standard": {
      const parsed = standardInputSchema.safeParse(input);
      if (!parsed.success) return undefined;
      const value = parsed.data;
      const minPromptWords = value.visual.min_prompt_words ?? 30;
      const maxPromptWords = value.visual.max_prompt_words ?? 60;
      const warnings: TaskCreationWarning[] = [];
      if (value.bgm.music !== null) warnings.push("bgm_resource_omitted");
      if (value.speech?.reference_audio != null) {
        warnings.push("reference_audio_omitted");
      }
      return taskCreationPresetSchema.parse({
        ...base(
          bundle,
          context,
          value.title ?? "Standard Video",
          warnings,
        ),
        configuration: {
          kind: "script",
          speech: value.speech ? speech(value.speech) : null,
          ...(value.authoring?.recipe ? { template: value.authoring.recipe.bundle } : {}),
          template_params: value.authoring?.recipe?.parameters ?? {},
          text_selection: selection(value.text_selection),
          visual: "mode" in value.visual
            ? {
              max_prompt_words: maxPromptWords,
              min_prompt_words: minPromptWords,
              mode: "none",
            }
            : {
              max_prompt_words: maxPromptWords,
              min_prompt_words: minPromptWords,
              mode: "provider",
              selection: selection(value.visual),
            },
        },
        draft: {
          bgm_mode: value.bgm.mode === "none" ? "loop" : value.bgm.mode,
          bgm_volume: value.bgm.volume,
          concurrency: value.execution.runninghub_concurrency,
          fps: value.video_fps,
          kind: "script",
          narration_enabled: value.authoring?.narration ?? true,
          visual_kind: resolveStandardAuthoring(value).visual_kind,
          max_prompt_words: maxPromptWords,
          min_prompt_words: minPromptWords,
          mode: value.mode,
          n_scenes: value.mode === "generate" ? value.n_scenes : 5,
          speech_speed: value.speech?.speed ?? 1.2,
          split_mode: value.mode === "fixed" ? value.split_mode : "paragraph",
          text: value.text,
          title: value.title ?? "",
        },
        kind: "script",
      });
    }
    case "asset-based": {
      const parsed = assetBasedInputSchema.safeParse(input);
      if (!parsed.success) return undefined;
      const value = parsed.data;
      const warnings: TaskCreationWarning[] = ["assets_omitted"];
      if (value.bgm.music !== null) warnings.push("bgm_resource_omitted");
      if (value.speech?.reference_audio != null) {
        warnings.push("reference_audio_omitted");
      }
      return taskCreationPresetSchema.parse({
        ...base(bundle, context, value.title || "Asset-based Video", warnings),
        configuration: {
          analysis_selection: selection(value.analysis_selection),
          animation: value.animation.mode === "none"
            ? { mode: "none" }
            : {
              mode: "provider",
              parameters: value.animation.parameters,
              selection: selection(value.animation.selection),
            },
          kind: "assets",
          speech: value.speech ? speech(value.speech) : null,
          template: value.template,
          template_params: value.template_params ?? {},
          text_selection: selection(value.text_selection),
        },
        draft: {
          concurrency: value.execution.runninghub_concurrency,
          intent: value.intent,
          kind: "assets",
          target_duration_seconds: value.target_duration_seconds,
          title: value.title,
        },
        kind: "assets",
      });
    }
    case "digital-human": {
      const parsed = digitalHumanInputSchema.safeParse(input);
      if (!parsed.success) return undefined;
      const value = parsed.data;
      const warnings: TaskCreationWarning[] = ["character_resource_omitted"];
      if (value.mode === "product") warnings.push("product_resource_omitted");
      if (value.speech?.reference_audio != null) {
        warnings.push("reference_audio_omitted");
      }
      return taskCreationPresetSchema.parse({
        ...base(
          bundle,
          context,
          value.mode === "product" && value.product_name.trim() !== ""
            ? value.product_name
            : "Digital Human",
          warnings,
        ),
        configuration: {
          kind: "avatar",
          ...(value.mode === "product"
            ? {
              presenter: {
                parameters: value.presenter.parameters,
                selection: selection(value.presenter.selection),
              },
            }
            : {}),
          speech: value.speech ? speech(value.speech) : null,
          text_selection: selection(value.text_selection),
          video: {
            parameters: value.video.parameters,
            selection: selection(value.video.selection),
          },
        },
        draft: {
          kind: "avatar",
          mode: value.mode,
          product_name: value.mode === "product" ? value.product_name : "",
          script: value.script,
          speech_speed: value.speech?.speed ?? 1.2,
          user_direction: value.user_direction,
          voice_id: value.speech.voice_id,
        },
        kind: "avatar",
      });
    }
    case "image-to-video": {
      const parsed = imageToVideoInputSchema.safeParse(input);
      if (!parsed.success) return undefined;
      const value = parsed.data;
      return taskCreationPresetSchema.parse({
        ...base(bundle, context, "Image to Video", ["images_omitted"]),
        configuration: {
          kind: "motion",
          parameters: value.parameters,
          selection: selection(value.selection),
        },
        draft: { kind: "motion", prompt: value.prompt },
        kind: "motion",
      });
    }
    case "action-transfer": {
      const parsed = actionTransferInputSchema.safeParse(input);
      if (!parsed.success) return undefined;
      const value = parsed.data;
      return taskCreationPresetSchema.parse({
        ...base(bundle, context, "Action Transfer", [
          "character_resource_omitted",
          "reference_video_omitted",
        ]),
        configuration: {
          kind: "transfer",
          parameters: value.parameters,
          selection: selection(value.selection),
        },
        draft: { kind: "transfer", prompt: value.prompt },
        kind: "transfer",
      });
    }
    default:
      return undefined;
  }
}
