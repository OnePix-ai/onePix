import type {
  RendererCapabilityCatalog,
  TaskCreationPresetV1,
} from "@onepix/contracts";
import { templateBundleRefSchema } from "@onepix/domain";
import { describe, expect, it } from "vitest";

import { resolveTaskCreationPreset } from
  "../../src/renderer/src/features/tasks/task-creation-preset.js";
import {
  resolveTaskCreationParameters,
  resolveTaskCreationSelection,
} from
  "../../src/renderer/src/features/tasks/task-creation-preset.js";

const selection = {
  model_id: "motion-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_id: "motion-provider",
};
const preset: TaskCreationPresetV1 = {
  configuration: { kind: "motion", parameters: { duration: 5 }, selection },
  draft: { kind: "motion", prompt: "缓慢推近" },
  kind: "motion",
  schema_version: 1,
  source_task_id: "task_history_motion",
  source_display_title: "历史图生视频",
  warnings: ["images_omitted"],
};

describe("task creation preset resolution", () => {
  it("omits only a stale capability selection and appends one bounded warning", () => {
    expect(resolveTaskCreationPreset(preset, { defaults: {}, entries: [] })).toEqual({
      configuration: preset.configuration,
      omittedSelections: ["motion.video"],
      warnings: ["images_omitted", "stale_capability_omitted"],
    });
    expect(resolveTaskCreationSelection({
      configured: selection,
      fallback: { ...selection, model_id: "fallback-model" },
      omittedSelections: ["motion.video"],
      slot: "motion.video",
    })).toBeUndefined();
  });

  it("retains a configuration only when every exact capability remains available", () => {
    const catalog: RendererCapabilityCatalog = {
      defaults: {},
      entries: [{
        alias: "Motion",
        capability: "video",
        enabled: true,
        model_display_name: "Motion model",
        ...selection,
        provider_display_name: "Motion provider",
        verified: true,
      }],
    };
    expect(resolveTaskCreationPreset(preset, catalog)).toEqual({
      configuration: preset.configuration,
      omittedSelections: [],
      warnings: ["images_omitted"],
    });
  });

  it("reuses provider parameters only while the exact recorded capability remains selected", () => {
    expect(resolveTaskCreationParameters({
      configured: selection,
      current: selection,
      parameters: { duration: 5 },
    })).toEqual({ duration: 5 });
    expect(resolveTaskCreationParameters({
      configured: selection,
      current: { ...selection, model_id: "replacement-model" },
      parameters: { duration: 5 },
    })).toBeUndefined();
    expect(resolveTaskCreationParameters({
      configured: selection,
      current: undefined,
      parameters: { duration: 5 },
    })).toBeUndefined();
  });

  it("retains valid selections when a sibling capability is stale", () => {
    const scriptSelection = {
      model_id: "script-model",
      profile_id: selection.profile_id,
      provider_id: "script-provider",
    };
    const speechSelection = {
      model_id: "speech-model",
      profile_id: selection.profile_id,
      provider_id: "speech-provider",
    };
    const scriptPreset: TaskCreationPresetV1 = {
      configuration: {
        kind: "script",
        speech: {
          mode: "direct",
          selection: speechSelection,
          speed: 1,
          voice_id: "voice-1",
        },
        template: templateBundleRefSchema.parse({
          digest: "a".repeat(64),
          id: "onepix.1080x1920.editorial",
          version: "1.0.0",
        }),
        template_params: { accent: "#18886E" },
        text_selection: scriptSelection,
        visual: { max_prompt_words: 20, min_prompt_words: 5, mode: "none" },
      },
      draft: {
        bgm_mode: "loop",
        bgm_volume: 0.1,
        concurrency: 1,
        fps: 30,
        kind: "script",
        max_prompt_words: 20,
        min_prompt_words: 5,
        mode: "fixed",
        n_scenes: 1,
        speech_speed: 1,
        split_mode: "paragraph",
        text: "文案",
        title: "同类任务",
      },
      kind: "script",
      schema_version: 1,
      source_task_id: "task_history_script",
      source_display_title: "同类任务",
      warnings: [],
    };
    const catalog: RendererCapabilityCatalog = {
      defaults: { speech: selection },
      entries: [{
        alias: "Text",
        capability: "text",
        enabled: true,
        model_display_name: "Script model",
        ...scriptSelection,
        provider_display_name: "Script provider",
        verified: true,
      }],
    };
    const resolved = resolveTaskCreationPreset(scriptPreset, catalog);
    expect(resolved.configuration).toEqual(scriptPreset.configuration);
    expect(resolved.omittedSelections).toEqual(["script.speech"]);
    expect(resolveTaskCreationSelection({
      configured: scriptSelection,
      fallback: selection,
      omittedSelections: resolved.omittedSelections,
      slot: "script.text",
    })).toEqual(scriptSelection);
  });
});
